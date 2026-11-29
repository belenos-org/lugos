// SPDX-License-Identifier: CECILL-C
import { LugosError, toSerializableError } from '../domain/errors.ts'
import type { AgentEvent } from '../domain/events.ts'
import type { JsonValue } from '../domain/json.ts'
import type { ModelRequest } from '../domain/model-call.ts'
import type { RunState } from '../domain/run-state.ts'
import type { Command, LoopInput, RunnableToolCall } from '../domain/transition.ts'
import { transition } from '../domain/transition.ts'
import type { IdGen } from '../ports/clock.ts'
import type { ModelPort } from '../ports/model.ts'
import type { Tool } from '../ports/tool.ts'

export type LoopSetup = {
  readonly model: ModelPort
  readonly tools: readonly Tool[]
  readonly maxParallelTools: number
  readonly context: unknown
  readonly ids: IdGen
  readonly signal: AbortSignal
  readonly state: RunState
  readonly start: LoopInput
}

type RunTools = Extract<Command, { type: 'run-tools' }>
type ToolSettled = Extract<LoopInput, { type: 'tool-settled' }>

/**
 * The shell: it executes the commands of `transition` and feeds their outcomes back as inputs,
 * until the state machine reaches a terminal event.
 */
export function runLoop(setup: LoopSetup): AsyncGenerator<AgentEvent> {
  let state = setup.state
  const tools = new Map(setup.tools.map((tool) => [tool.name, tool]))

  async function* feed(input: LoopInput): AsyncGenerator<AgentEvent> {
    const next = transition(state, input)
    state = next.state
    for (const command of next.commands) {
      if (command.type === 'emit') yield command.event
      else {
        const outcomes =
          command.type === 'call-model' ? callModel(command.request) : runTools(command)
        for await (const outcome of outcomes) yield* feed(outcome)
      }
    }
  }

  async function* callModel(request: Omit<ModelRequest, 'signal'>): AsyncGenerator<LoopInput> {
    const messageId = setup.ids.next()
    try {
      for await (const part of setup.model.stream({ ...request, signal: setup.signal })) {
        yield { type: 'model-part', messageId, part }
        if (state.status === 'finished') return
      }
    } catch (error) {
      yield { type: 'model-failed', error: toSerializableError(error) }
      return
    }
    yield { type: 'model-ended' }
  }

  /** Runs at most `maxParallelTools` tool calls at a time and yields them as they settle. */
  async function* runTools({ step, calls }: RunTools): AsyncGenerator<ToolSettled> {
    const waiting = [...calls]
    const running = new Map<number, Promise<ToolSettled>>()
    const launch = () => {
      while (running.size < setup.maxParallelTools) {
        const call = waiting.shift()
        if (call === undefined) return
        running.set(call.index, runTool(call, step))
      }
    }
    launch()
    while (running.size > 0) {
      const settled = await Promise.race(running.values())
      running.delete(settled.index)
      launch()
      yield settled
    }
  }

  async function runTool(call: RunnableToolCall, step: number): Promise<ToolSettled> {
    const settled = (outcome: ToolSettled['outcome']): ToolSettled => ({
      type: 'tool-settled',
      index: call.index,
      outcome,
    })
    try {
      const tool = tools.get(call.name)
      if (tool === undefined) throw new LugosError('tool_unknown', `no tool named ${call.name}`)
      let input = call.input
      if (tool.validate) {
        const checked = await tool.validate['~standard'].validate(input)
        if (checked.issues) {
          return settled({ type: 'invalid', issues: checked.issues.map((issue) => issue.message) })
        }
        input = checked.value
      }
      const ctx = { context: setup.context, signal: setup.signal, step, callId: call.callId }
      return settled({ type: 'returned', value: toJson(await tool.execute(input, ctx)) })
    } catch (error) {
      return settled({ type: 'threw', error: toSerializableError(error) })
    }
  }

  return feed(setup.start)
}

/** A tool's return value as JSON data; `undefined` becomes `null`. */
function toJson(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value ?? null))
}

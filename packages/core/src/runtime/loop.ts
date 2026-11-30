// SPDX-License-Identifier: CECILL-C
import type { StandardSchemaV1 } from '@standard-schema/spec'
import type { Decision } from '../domain/decision.ts'
import { LugosError, toSerializableError } from '../domain/errors.ts'
import type { AgentEvent } from '../domain/events.ts'
import type { JsonValue } from '../domain/json.ts'
import { isJsonValue } from '../domain/json.ts'
import type { ModelRequest } from '../domain/model-call.ts'
import type { RunState } from '../domain/run-state.ts'
import { isToolError } from '../domain/tool-call.ts'
import type { Command, Consult, LoopInput, RunnableToolCall } from '../domain/transition.ts'
import { transition } from '../domain/transition.ts'
import type { IdGen } from '../ports/clock.ts'
import type { Middleware, StepContext } from '../ports/middleware.ts'
import type { ModelPort } from '../ports/model.ts'
import type { Tool } from '../ports/tool.ts'

/** Validates a parsed structured answer. */
export type OutputCheck = (value: unknown) => Promise<StandardSchemaV1.Result<unknown>>

export type LoopSetup = {
  readonly model: ModelPort
  readonly tools: readonly Tool[]
  readonly maxParallelTools: number
  readonly middleware: readonly Middleware[]
  readonly context: unknown
  readonly ids: IdGen
  readonly checkOutput?: OutputCheck
  readonly signal: AbortSignal
  readonly state: RunState
  readonly start: Extract<LoopInput, { type: 'start' }>
}

type RunTools = Extract<Command, { type: 'run-tools' }>
type ToolSettled = Extract<LoopInput, { type: 'tool-settled' }>
type Aborted = Extract<LoopInput, { type: 'aborted' }>

/**
 * The shell: it executes the commands of `transition` and feeds their outcomes back as inputs,
 * until the state machine reaches a terminal event. It tells an abort from a failure by
 * `signal.aborted` alone, and does not run a command once the signal fired.
 */
export function runLoop(setup: LoopSetup): AsyncGenerator<AgentEvent> {
  let state = setup.state
  const tools = new Map(setup.tools.map((tool) => [tool.name, tool]))

  async function* feed(input: LoopInput): AsyncGenerator<AgentEvent> {
    const next = transition(state, input)
    state = next.state
    for (const command of next.commands) {
      if (command.type === 'emit') yield command.event
      else if (setup.signal.aborted) yield* feed({ type: 'aborted' })
      else {
        const outcomes =
          command.type === 'call-model'
            ? callModel(command.request)
            : command.type === 'consult'
              ? consult(command)
              : command.type === 'check-output'
                ? checkOutput(command.value)
                : runTools(command)
        for await (const outcome of outcomes) yield* feed(outcome)
      }
    }
  }

  /**
   * Runs a hook through the middleware in declaration order, up to the first non-`proceed`. A
   * hook that throws fails the run.
   */
  async function* consult(command: Consult): AsyncGenerator<LoopInput> {
    const ctx = {
      runId: state.runId,
      step: command.step,
      messages: state.messages,
      context: setup.context,
    }
    let decision: Decision = { kind: 'proceed' }
    try {
      for (const middleware of setup.middleware) {
        decision = (await ask(middleware, command, ctx)) ?? decision
        if (decision.kind !== 'proceed') break
      }
    } catch (error) {
      yield { type: 'failed', error: toSerializableError(error) }
      return
    }
    const requestId = decision.kind === 'interrupt' && { requestId: setup.ids.next() }
    const effect = command.hook === 'beforeTool' && tools.get(command.call.name)?.effect
    yield { type: 'decided', consult: command, decision, ...requestId, ...(effect && { effect }) }
  }

  /**
   * Streams one model call. On abort it stops waiting for the next part, so a model that ignores
   * its signal cannot hold the run; the stream is closed without waiting for it.
   */
  async function* callModel(request: Omit<ModelRequest, 'signal'>): AsyncGenerator<LoopInput> {
    const messageId = setup.ids.next()
    const abort = abortion(setup.signal)
    const parts = setup.model.stream({ ...request, signal: setup.signal })[Symbol.asyncIterator]()
    let open = true
    try {
      while (true) {
        const next = await Promise.race([abort.fired, parts.next()])
        if (next === null || setup.signal.aborted) break
        if (next.done === true) {
          open = false
          break
        }
        yield { type: 'model-part', messageId, part: next.value }
        if (state.status === 'finished') return
      }
    } catch (error) {
      open = false
      if (!setup.signal.aborted) {
        // An adapter says that the request was never sent with `requestSent: false`.
        const requestSent = Reflect.get(Object(error), 'requestSent') !== false
        yield { type: 'failed', error: toSerializableError(error), requestSent }
        return
      }
    } finally {
      abort.stop()
      if (open) parts.return?.().catch(() => {})
    }
    yield { type: setup.signal.aborted ? 'model-aborted' : 'model-ended' }
  }

  /** Validates a structured answer; a validator that throws fails the run. */
  async function* checkOutput(value: unknown): AsyncGenerator<LoopInput> {
    try {
      const checked = (await setup.checkOutput?.(value)) ?? { value }
      yield checked.issues
        ? { type: 'output-checked', value, issues: checked.issues.map((issue) => issue.message) }
        : { type: 'output-checked', value: checked.value, issues: [] }
    } catch (error) {
      yield { type: 'failed', error: toSerializableError(error) }
    }
  }

  /**
   * Runs at most `maxParallelTools` tool calls at a time and yields them as they settle. On abort
   * it stops waiting, so a tool that ignores its signal cannot hold the run; late results are lost.
   */
  async function* runTools({ step, calls }: RunTools): AsyncGenerator<ToolSettled | Aborted> {
    const waiting = [...calls]
    const running = new Map<number, Promise<ToolSettled>>()
    const launch = () => {
      while (running.size < setup.maxParallelTools) {
        const call = waiting.shift()
        if (call === undefined) return
        running.set(call.index, runTool(call, step))
      }
    }
    const abort = abortion(setup.signal)
    try {
      launch()
      while (running.size > 0) {
        const settled = await Promise.race([abort.fired, ...running.values()])
        if (settled === null || setup.signal.aborted) {
          yield { type: 'aborted' }
          return
        }
        running.delete(settled.index)
        launch()
        yield settled
      }
    } finally {
      abort.stop()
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
      const asks =
        call.approved !== true &&
        (typeof tool.needsApproval === 'function'
          ? await tool.needsApproval(input, ctx)
          : tool.needsApproval === true)
      if (asks)
        return settled({ type: 'approval', requestId: setup.ids.next(), effect: tool.effect })
      const value: unknown = await tool.execute(input, ctx)
      if (isToolError(value))
        return settled({ type: 'coded', code: value.code, message: value.message })
      return settled({ type: 'returned', value: toJson(value) })
    } catch (error) {
      return settled({ type: 'threw', error: toSerializableError(error) })
    }
  }

  return feed(setup.signal.aborted ? { ...setup.start, aborted: true } : setup.start)
}

/** Resolves `fired` with `null` when the signal fires; `stop` removes the listener. */
function abortion(signal: AbortSignal): { fired: Promise<null>; stop: () => void } {
  let stop = () => {}
  const fired = new Promise<null>((resolve) => {
    const listener = () => resolve(null)
    if (signal.aborted) resolve(null)
    signal.addEventListener('abort', listener)
    stop = () => signal.removeEventListener('abort', listener)
  })
  return { fired, stop }
}

/** A tool's return value as JSON data; `undefined` becomes `null`. */
function toJson(value: unknown): JsonValue {
  const json: unknown = JSON.parse(JSON.stringify(value ?? null))
  if (isJsonValue(json)) return json
  throw new TypeError('the tool returned a value JSON cannot carry')
}

function ask(middleware: Middleware, command: Consult, ctx: StepContext) {
  switch (command.hook) {
    case 'beforeModel':
      return middleware.beforeModel?.(ctx)
    case 'afterModel':
      return middleware.afterModel?.(ctx, command.reply)
    case 'beforeTool':
      return middleware.beforeTool?.(ctx, command.call)
    case 'afterTool':
      return middleware.afterTool?.(ctx, command.call, command.result)
  }
}

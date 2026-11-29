// SPDX-License-Identifier: CECILL-C

import { costOf, outputAllowance } from './budget.ts'
import type { SerializableError } from './errors.ts'
import { toSerializableError } from './errors.ts'
import type { AgentEvent, StopReason } from './events.ts'
import type { JsonValue } from './json.ts'
import type { AssistantMessage } from './messages.ts'
import type { ModelRequest, ModelStreamPart } from './model-call.ts'
import { requestByteLength } from './model-call.ts'
import { addMoney } from './money.ts'
import type { RunState } from './run-state.ts'
import type { ToolCall, ToolResult } from './tool-call.ts'
import type { Usage } from './usage.ts'
import { addUsage } from './usage.ts'

/**
 * A fact fed to `transition`: something that happened. Ids and times arrive here as values.
 * `aborted` means the run's signal fired outside a model call; `model-aborted`, during one.
 */
export type LoopInput =
  | {
      readonly type: 'start'
      readonly runId: string
      readonly at: number
      readonly aborted?: boolean
    }
  | { readonly type: 'model-part'; readonly messageId: string; readonly part: ModelStreamPart }
  | { readonly type: 'model-ended' }
  | { readonly type: 'model-failed'; readonly error: SerializableError }
  | { readonly type: 'model-aborted' }
  | { readonly type: 'aborted' }
  | { readonly type: 'tool-settled'; readonly index: number; readonly outcome: ToolOutcome }

/** How the shell's run of one tool call ended: validation, then execution. */
export type ToolOutcome =
  | { readonly type: 'returned'; readonly value: JsonValue }
  | { readonly type: 'threw'; readonly error: SerializableError }
  | { readonly type: 'invalid'; readonly issues: readonly string[] }

/** A tool call the shell must validate and execute; `index` is its place in the batch. */
export type RunnableToolCall = {
  readonly index: number
  readonly callId: string
  readonly name: string
  readonly input: unknown
}

/** A request from `transition` to the shell. */
export type Command =
  | { readonly type: 'emit'; readonly event: AgentEvent }
  | { readonly type: 'call-model'; readonly request: Omit<ModelRequest, 'signal'> }
  | {
      readonly type: 'run-tools'
      readonly step: number
      readonly calls: readonly RunnableToolCall[]
    }

export type Transition = { readonly state: RunState; readonly commands: readonly Command[] }

const emit = (event: AgentEvent): Command => ({ type: 'emit', event })

/** The pure agent loop: every decision on run state and event order is taken here. */
export function transition(state: RunState, input: LoopInput): Transition {
  if (state.status === 'finished') return { state, commands: [] }
  switch (input.type) {
    case 'start':
      return start(state, input.runId, input.at, input.aborted === true)
    case 'model-part':
      return receivePart(state, input.messageId, input.part)
    case 'model-ended':
      return endModelCall(state)
    case 'model-failed':
      return fail(state, input.error)
    case 'model-aborted': {
      // The model call was sent, so it is charged like a completed one; its reply is dropped.
      const charged = charge(state)
      const ended = finish(charged.state, 'aborted')
      return { state: ended.state, commands: [...charged.commands, ...ended.commands] }
    }
    case 'aborted':
      return finish(state, 'aborted')
    case 'tool-settled':
      return settleTool(state, input.index, input.outcome)
  }
}

function start(state: RunState, runId: string, at: number, aborted: boolean): Transition {
  const started = { ...state, runId, startedAt: at }
  const next = aborted ? finish(started, 'aborted') : nextStep(started)
  return {
    state: next.state,
    commands: [emit({ type: 'run.started', runId, agent: state.agent }), ...next.commands],
  }
}

/**
 * Starts the next step with a model call, unless the run has used all its steps or the call's
 * worst case does not fit the remaining budget. The input bound excludes `maxOutputTokens`.
 */
function nextStep(state: RunState): Transition {
  if (state.step >= state.budget.maxSteps) return finish(state, 'max_steps')
  const input = {
    messages: state.messages,
    tools: state.tools,
    toolChoice: 'auto' as const,
    responseFormat: { type: 'text' as const },
  }
  const inputTokens = requestByteLength(input)
  const allowed = outputAllowance(state.budget, state, state.price, inputTokens)
  if (allowed < 1) return finish(state, 'budget')
  const bounded = Number.isFinite(allowed)
  const request = bounded ? { ...input, maxOutputTokens: allowed } : input
  const worstCase = { inputTokens, outputTokens: bounded ? allowed : 0 }
  const next: RunState = { ...state, status: 'model', step: state.step + 1, worstCase }
  return {
    state: next,
    commands: [emit({ type: 'step.started', step: next.step }), { type: 'call-model', request }],
  }
}

function receivePart(state: RunState, messageId: string, part: ModelStreamPart): Transition {
  const reply = state.reply
  switch (part.type) {
    case 'text-delta':
      return {
        state: { ...state, reply: { ...reply, text: reply.text + part.delta } },
        commands: [emit({ type: 'text.delta', messageId, delta: part.delta })],
      }
    case 'tool-call': {
      const call = { callId: part.callId, name: part.name, input: part.input }
      return {
        state: { ...state, reply: { ...reply, toolCalls: [...reply.toolCalls, call] } },
        commands: [],
      }
    }
    case 'finish':
      return {
        state: { ...state, reply: part.usage ? { ...reply, usage: part.usage } : reply },
        commands: [],
      }
    case 'error':
      return fail(state, toSerializableError(part.error))
  }
}

/** Charges the current model call: its reported usage, completed by its worst case. */
function charge(state: RunState): Transition {
  const reported = state.reply.usage
  const usage: Usage =
    reported?.inputTokens !== undefined && reported.outputTokens !== undefined
      ? { inputTokens: reported.inputTokens, outputTokens: reported.outputTokens }
      : {
          inputTokens: reported?.inputTokens ?? state.worstCase.inputTokens,
          outputTokens: reported?.outputTokens ?? state.worstCase.outputTokens,
          estimated: true,
        }
  const cost = state.price && costOf(usage, state.price)
  const next: RunState = {
    ...state,
    usage: addUsage(state.usage, usage),
    ...(cost && { cost: state.cost ? addMoney(state.cost, cost) : cost }),
    reply: { text: '', toolCalls: [] },
  }
  return {
    state: next,
    commands: [emit(cost ? { type: 'usage', usage, cost } : { type: 'usage', usage })],
  }
}

function endModelCall(state: RunState): Transition {
  const { text, toolCalls } = state.reply
  const charged = charge(state)
  const reply: AssistantMessage = {
    role: 'assistant',
    content: [
      ...(text === '' ? [] : [{ type: 'text' as const, text }]),
      ...toolCalls.map((call) => ({ type: 'tool-call' as const, ...call })),
    ],
  }
  const next: RunState = { ...charged.state, messages: [...state.messages, reply] }
  const then = toolCalls.length === 0 ? finish(next, 'end', text) : startTools(next, toolCalls)
  return { state: then.state, commands: [...charged.commands, ...then.commands] }
}

/** Settles unknown names and invalid JSON at once; the shell runs the other tool calls. */
function startTools(state: RunState, batch: readonly ToolCall[]): Transition {
  const runnable: RunnableToolCall[] = []
  const results = batch.map((call, index): ToolResult | null => {
    if (!state.tools.some((tool) => tool.name === call.name)) {
      return errorResult(call, `Unknown tool: ${call.name}`)
    }
    try {
      const input: unknown = JSON.parse(call.input)
      runnable.push({ index, callId: call.callId, name: call.name, input })
      return null
    } catch {
      return errorResult(call, 'Invalid input: not valid JSON')
    }
  })
  const flushed = flushResults({ ...state, status: 'tools', batch, results, emitted: 0 })
  const run: Command[] =
    runnable.length === 0 ? [] : [{ type: 'run-tools', step: state.step, calls: runnable }]
  return {
    state: flushed.state,
    commands: [
      ...batch.map((call) => emit({ type: 'tool.call', call })),
      ...flushed.commands,
      ...run,
    ],
  }
}

function settleTool(state: RunState, index: number, outcome: ToolOutcome): Transition {
  const call = state.batch[index]
  if (state.status !== 'tools' || call === undefined) return { state, commands: [] }
  const result: ToolResult =
    outcome.type === 'returned'
      ? { callId: call.callId, name: call.name, kind: 'value', output: outcome.value }
      : errorResult(
          call,
          outcome.type === 'threw'
            ? `${outcome.error.name}: ${outcome.error.message}`
            : `Invalid input: ${outcome.issues.join('; ')}`,
        )
  const results = state.results.map((settled, at) => (at === index ? result : settled))
  return flushResults({ ...state, results })
}

/** Emits settled results in call order; once the batch is complete, sends them to the model. */
function flushResults(state: RunState): Transition {
  const commands: Command[] = []
  let emitted = state.emitted
  for (let result = state.results[emitted]; result; result = state.results[++emitted]) {
    commands.push(emit({ type: 'tool.result', result }))
  }
  if (emitted < state.batch.length) return { state: { ...state, emitted }, commands }
  const content = state.results.flatMap((result) =>
    result === null ? [] : [{ type: 'tool-result' as const, ...result }],
  )
  const next = nextStep({
    ...state,
    messages: [...state.messages, { role: 'tool', content }],
    batch: [],
    results: [],
    emitted: 0,
  })
  return { state: next.state, commands: [...commands, ...next.commands] }
}

function errorResult(call: ToolCall, output: string): ToolResult {
  return { callId: call.callId, name: call.name, kind: 'error', output }
}

function finish(state: RunState, stopReason: StopReason, output?: string): Transition {
  const event: AgentEvent =
    output === undefined
      ? { type: 'run.finished', stopReason }
      : { type: 'run.finished', stopReason, output }
  return { state: { ...state, status: 'finished' }, commands: [emit(event)] }
}

function fail(state: RunState, error: SerializableError): Transition {
  return {
    state: { ...state, status: 'finished' },
    commands: [emit({ type: 'run.error', error })],
  }
}

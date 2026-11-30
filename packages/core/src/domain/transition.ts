// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C

import { outputAllowance } from './budget.ts'
import type { Approvals, Decision, Elicitation } from './decision.ts'
import type { SerializableError } from './errors.ts'
import { toSerializableError } from './errors.ts'
import type { AgentEvent, StopReason } from './events.ts'
import type { JsonValue } from './json.ts'
import type { AssistantMessage, Message } from './messages.ts'
import type { ModelRequest, ModelStreamPart } from './model-call.ts'
import { jsonByteLength, requestBytes } from './model-call.ts'
import type { ConversationExchange, Reply, RunState, SerializedRunState } from './run-state.ts'
import { emptyReply, serializeRunState } from './run-state.ts'
import type { Effect, ToolCall, ToolErrorCode, ToolResult } from './tool-call.ts'
import type { Usage } from './usage.ts'
import { addUsage } from './usage.ts'

/**
 * A fact fed to `transition`: something that happened. Ids and times arrive here as values.
 * `aborted` means the run's signal fired outside a model call; `model-aborted`, during one.
 * A `start` with `approvals` resumes a restored state; a `decided` interrupt carries its id and,
 * for a `beforeTool` hook, the tool's effect.
 * `failed` means a model call, a hook or the output validator failed; `output-checked` gives the
 * validator's answer, valid when it has no issue, with the `parsed` JSON it was given. `loaded` and
 * `appended` are the conversation store's answers; a store that rejects gives `failed`.
 */
export type LoopInput =
  | {
      readonly type: 'start'
      readonly runId: string
      readonly at: number
      readonly aborted?: boolean
      readonly approvals?: Approvals
    }
  | { readonly type: 'model-part'; readonly messageId: string; readonly part: ModelStreamPart }
  | { readonly type: 'model-ended' }
  | { readonly type: 'failed'; readonly error: SerializableError; readonly requestSent?: boolean }
  | {
      readonly type: 'output-checked'
      readonly value: unknown
      readonly parsed: JsonValue
      readonly issues: readonly string[]
    }
  | { readonly type: 'model-aborted' }
  | { readonly type: 'aborted' }
  | { readonly type: 'tool-settled'; readonly index: number; readonly outcome: ToolOutcome }
  | {
      readonly type: 'decided'
      readonly consult: Consult
      readonly decision: Decision
      readonly requestId?: string
      readonly effect?: Effect
    }
  | { readonly type: 'loaded'; readonly exchanges: readonly ConversationExchange[] }
  | { readonly type: 'appended'; readonly output: unknown; readonly parsed: JsonValue }
  | { readonly type: 'saved' }
  | { readonly type: 'lease-lost' }
  | { readonly type: 'store-failed'; readonly message: string }

/** How the shell's run of one tool call ended: validation, then execution. */
export type ToolOutcome =
  | { readonly type: 'returned'; readonly value: JsonValue }
  | { readonly type: 'threw'; readonly error: SerializableError }
  | { readonly type: 'coded'; readonly code: ToolErrorCode; readonly message: string }
  | { readonly type: 'invalid'; readonly issues: readonly string[] }
  | {
      readonly type: 'approval'
      readonly requestId: string
      readonly effect: Effect
      readonly elicitation?: Elicitation
    }

/** A journal entry of a `write` or `external` tool call, by idempotency key. */
export type JournalEntry = {
  readonly key: string
  /** The approval that allowed this attempt: the `requestId` of an approved unknown-outcome request. */
  readonly attempt?: string
  /** Absent while the tool call's outcome is unknown. */
  readonly outcome?: Extract<ToolOutcome, { readonly type: 'returned' | 'coded' | 'threw' }>
}

/** How a run ended: its stop reason, with its output as JSON data for `end`, or its error. */
export type RunEnd =
  | { readonly stopReason: StopReason; readonly output?: JsonValue }
  | { readonly error: SerializableError }

/** What a save point writes (ADR 0008, section 2). */
export type Save =
  | {
      readonly point: 'created' | 'model' | 'reply' | 'interrupt'
      readonly state: SerializedRunState
    }
  | { readonly point: 'begin' | 'settle'; readonly entry: JournalEntry }
  | { readonly point: 'end'; readonly state: SerializedRunState; readonly end: RunEnd }

/**
 * A tool call the shell must validate and execute; `index` is its place in the batch. Unless it
 * is `approved`, the shell first asks the tool's `needsApproval` and `elicitation`. `answer` is
 * the content of an approved elicitation, passed to the tool as `ctx.answer`.
 */
export type RunnableToolCall = {
  readonly approved?: boolean
  readonly answer?: JsonValue
  readonly index: number
  /** The idempotency key, `runId:step:index`, given to the tool as `ctx.idempotencyKey`. */
  readonly key: string
  readonly callId: string
  readonly name: string
  readonly input: unknown
}

/**
 * A request from `transition` to the shell; `check-output` validates the parsed final answer.
 * `append-conversation` is the commit point: once started, only the store's answer decides.
 * A `save` is never abortable, and no command is issued after it until it is applied.
 */
export type Command =
  | { readonly type: 'emit'; readonly event: AgentEvent }
  | { readonly type: 'save'; readonly save: Save }
  | { readonly type: 'call-model'; readonly request: Omit<ModelRequest, 'signal'> }
  | {
      readonly type: 'run-tools'
      readonly step: number
      readonly calls: readonly RunnableToolCall[]
    }
  | { readonly type: 'check-output'; readonly value: JsonValue }
  | { readonly type: 'load-conversation'; readonly id: string }
  | {
      readonly type: 'append-conversation'
      readonly id: string
      readonly exchange: ConversationExchange
      readonly output: unknown
    }
  | Consult

/** A request to run one hook through the middleware chain; `step` is the step it belongs to. */
export type Consult = { readonly type: 'consult'; readonly step: number } & (
  | { readonly hook: 'beforeModel' }
  | { readonly hook: 'afterModel'; readonly reply: AssistantMessage }
  | { readonly hook: 'beforeTool'; readonly index: number; readonly call: ToolCall }
  | {
      readonly hook: 'afterTool'
      readonly index: number
      readonly call: ToolCall
      readonly result: ToolResult
      /** The end tool's returned value, kept only if `afterTool` proceeds. */
      readonly end?: { readonly value: JsonValue }
    }
)

export type Transition = { readonly state: RunState; readonly commands: readonly Command[] }

const emit = (event: AgentEvent): Command => ({ type: 'emit', event })

/** The pure agent loop: every decision on run state and event order is taken here. */
export function transition(state: RunState, input: LoopInput): Transition {
  if (input.type === 'saved') {
    // The held commands run up to the next save, which holds the rest in turn.
    const upTo = state.after.findIndex((command) => command.type === 'save') + 1 || Infinity
    return {
      state: { ...state, after: state.after.slice(upTo) },
      commands: state.after.slice(0, upTo),
    }
  }
  if (input.type === 'lease-lost' || input.type === 'store-failed') return unsaved(state, input)
  if (state.status === 'finished') return { state, commands: [] }
  switch (input.type) {
    case 'start':
      return start(state, input)
    case 'model-part':
      return receivePart(state, input.messageId, input.part)
    case 'model-ended':
      return endModelCall(state)
    case 'failed':
      return fail(state, input.error, input.requestSent !== false)
    case 'output-checked':
      return input.issues.length === 0
        ? end(state, input.value, input.parsed)
        : fail(state, invalidOutput(input.issues.join('; ')))
    case 'model-aborted': {
      // The model call was sent, so it is charged like a completed one; its reply is dropped.
      const charged = charge(state)
      const ended = finish(charged.state, 'aborted')
      return { state: ended.state, commands: [...charged.commands, ...ended.commands] }
    }
    case 'aborted':
      return finish(state, 'aborted')
    case 'loaded':
      return nextStep(withHistory(state, input.exchanges))
    case 'appended':
      return finish(state, 'end', input.output, input.parsed)
    case 'tool-settled':
      return settleTool(state, input.index, input.outcome)
    case 'decided': {
      const { consult, decision } = input
      const then = decide(state, consult, decision, input.requestId ?? '', input.effect)
      if (decision.kind === 'proceed') return then
      const noted = emit({ type: 'decision', hook: consult.hook, decision })
      return { state: then.state, commands: [noted, ...then.commands] }
    }
  }
}

/** Starts a run; a new one is created at its first save point, before `run.started`. */
function start(state: RunState, input: Extract<LoopInput, { type: 'start' }>): Transition {
  const { runId, at, approvals } = input
  const started = { ...state, runId, startedAt: at }
  const began = emit({ type: 'run.started', runId, agent: state.agent })
  if (input.aborted === true) {
    // A run aborted before it starts saves nothing.
    const aborted = emit({ type: 'run.finished', stopReason: 'aborted' })
    return { state: { ...started, status: 'finished' }, commands: [began, aborted] }
  }
  const id = state.conversation?.id
  const next: Transition = approvals
    ? resume(started, approvals)
    : id !== undefined
      ? { state: started, commands: [{ type: 'load-conversation', id }] }
      : nextStep(started)
  const then = { state: next.state, commands: [began, ...next.commands] }
  if (approvals) return then
  return saving({ point: 'created', state: serializeRunState(started, { point: 'created' }) }, then)
}

/** Issues a save; the commands of `then` wait in the state until it is applied. */
function saving(save: Save, then: Transition): Transition {
  const after = [...then.commands, ...then.state.after]
  return { state: { ...then.state, after }, commands: [{ type: 'save', save }] }
}

/**
 * Ends an execution whose save was fenced out or failed, without saving again; `run.started`
 * still comes first when the created save held it.
 */
function unsaved(
  state: RunState,
  input: Extract<LoopInput, { type: 'lease-lost' | 'store-failed' }>,
): Transition {
  const started = state.after.filter(
    (each) => each.type === 'emit' && each.event.type === 'run.started',
  )
  const error: SerializableError =
    input.type === 'store-failed'
      ? { name: 'LugosError', message: input.message, code: 'run_store_failed' }
      : { name: 'LugosError', message: 'another execution holds the run', code: 'lease_lost' }
  const failed = emit({ type: 'run.error', error })
  return { state: { ...state, status: 'finished', after: [] }, commands: [...started, failed] }
}

/**
 * Answers the approval requests of a restored state, then continues where the run stopped. An
 * edited input replaces the model's for the tool call only; the transcript keeps the original.
 */
function resume(state: RunState, approvals: Approvals): Transition {
  const [first] = state.requests
  let next: RunState = { ...state, status: 'deciding', requests: [], cleared: [] }
  const answers: { [callId: string]: JsonValue } = {}
  if (first !== undefined && first.call === undefined) {
    return approvals[first.requestId]?.answer === 'approved'
      ? callModel(next)
      : finish(next, 'denied')
  }
  for (const request of state.requests) {
    const index = state.batch.findIndex((call) => call.callId === request.call?.callId)
    const call = state.batch[index]
    const answer = approvals[request.requestId]
    if (call === undefined) continue
    if (answer?.answer !== 'approved') {
      next = withResult(
        next,
        index,
        denied(call, answer?.reason ?? 'The approver denied this call.'),
      )
      continue
    }
    const edits =
      answer.input === undefined ? next.edits : { ...next.edits, [call.callId]: answer.input }
    if (answer.content !== undefined) answers[call.callId] = answer.content
    next = { ...next, cleared: [...next.cleared, index], edits }
  }
  return gate(next, answers)
}

/** Starts the next step, unless the run has used all its steps; `beforeModel` runs first. */
function nextStep(state: RunState): Transition {
  if (state.step >= state.budget.maxSteps) return finish(state, 'max_steps')
  if (!state.hooks.includes('beforeModel')) return callModel(state)
  const consult: Consult = { type: 'consult', hook: 'beforeModel', step: state.step + 1 }
  return { state: { ...state, status: 'deciding' }, commands: [consult] }
}

/**
 * Calls the model, unless the call's worst case does not fit the remaining budget. The input
 * bound excludes `maxOutputTokens`.
 */
function callModel(state: RunState): Transition {
  const input = {
    messages: state.messages,
    tools: state.tools,
    toolChoice: state.toolChoice,
    responseFormat: state.format,
  }
  const inputTokens = requestBytes(input, state.messageBytes)
  const allowed = outputAllowance(state.budget, state.usage, inputTokens)
  if (allowed < 1) return finish(state, 'budget')
  const bounded = Number.isFinite(allowed)
  const request = bounded ? { ...input, maxOutputTokens: allowed } : input
  const worstCase = { inputTokens, outputTokens: bounded ? allowed : 0 }
  const next: RunState = { ...state, status: 'model', step: state.step + 1, worstCase }
  const saved = serializeRunState(next, { point: 'model', worstCase })
  return saving(
    { point: 'model', state: saved },
    {
      state: next,
      commands: [emit({ type: 'step.started', step: next.step }), { type: 'call-model', request }],
    },
  )
}

function receivePart(state: RunState, messageId: string, part: ModelStreamPart): Transition {
  const reply = { ...state.reply, messageId }
  switch (part.type) {
    case 'text-delta': {
      // Held text waits for `afterModel`; in tool-only answer mode, text never reaches an event.
      const delta = emit({ type: 'text.delta', messageId, delta: part.delta })
      return {
        state: { ...state, reply: { ...reply, text: reply.text + part.delta } },
        commands: state.streamText === 'live' ? [delta] : [],
      }
    }
    case 'tool-call': {
      const call = { callId: part.callId, name: part.name, input: part.input }
      return {
        state: { ...state, reply: { ...reply, toolCalls: [...reply.toolCalls, call] } },
        commands: [],
      }
    }
    case 'finish': {
      const finished = { ...reply, finishReason: part.finishReason }
      return {
        state: { ...state, reply: part.usage ? { ...finished, usage: part.usage } : finished },
        commands: [],
      }
    }
    case 'error':
      return fail(state, toSerializableError(part.error), part.requestSent !== false)
  }
}

/**
 * Charges the current model call: its reported counts, each replaced by its worst case when it is
 * missing or not a non-negative integer. The call is then over, so the state leaves `model`.
 */
function charge(state: RunState): Transition {
  const inputTokens = counted(state.reply.usage?.inputTokens)
  const outputTokens = counted(state.reply.usage?.outputTokens)
  const usage: Usage =
    inputTokens !== undefined && outputTokens !== undefined
      ? { inputTokens, outputTokens }
      : {
          inputTokens: inputTokens ?? state.worstCase.inputTokens,
          outputTokens: outputTokens ?? state.worstCase.outputTokens,
          estimated: true,
        }
  const next: RunState = {
    ...state,
    status: 'deciding',
    usage: addUsage(state.usage, usage),
    reply: emptyReply,
  }
  return { state: next, commands: [emit({ type: 'usage', usage })] }
}

/** A reported token count, unless it is not a non-negative integer: a provider is not trusted. */
function counted(tokens: number | undefined): number | undefined {
  return tokens !== undefined && Number.isSafeInteger(tokens) && tokens >= 0 ? tokens : undefined
}

/** Finish reasons of a reply the model did not complete; a stream without `finish` is one too. */
const incomplete: readonly (string | undefined)[] = [
  undefined,
  'length',
  'content-filter',
  'error',
  'interrupted',
]

/**
 * Ends a model call. An incomplete reply is charged, then fails the run with `model_incomplete`:
 * its text is not an answer and its tool calls do not run.
 */
function endModelCall(state: RunState): Transition {
  const reason = state.reply.finishReason?.unified
  if (incomplete.includes(reason)) {
    const detail = reason === undefined ? 'no finish part' : `finish reason: ${reason}`
    const message = `the model reply is incomplete (${detail})`
    return fail(state, { name: 'LugosError', message, code: 'model_incomplete' })
  }
  const charged = charge(state)
  const then = state.hooks.includes('afterModel')
    ? {
        state: { ...charged.state, status: 'deciding' as const, reply: state.reply },
        commands: [
          {
            type: 'consult' as const,
            hook: 'afterModel' as const,
            step: state.step,
            reply: assistantMessage(state.reply),
          },
        ],
      }
    : afterReply(charged.state, state.reply)
  return { state: then.state, commands: [...charged.commands, ...then.commands] }
}

function assistantMessage({ text, toolCalls }: Reply): AssistantMessage {
  return {
    role: 'assistant',
    content: [
      ...(text === '' ? [] : [{ type: 'text' as const, text }]),
      ...toolCalls.map((call) => ({ type: 'tool-call' as const, ...call })),
    ],
  }
}

/**
 * Keeps the reply, saved before its held text: its tool calls start, or the run ends with its
 * text. A structured answer is parsed here, then validated by the shell; it is never retried. In
 * tool-only answer mode, a reply without tool calls is dropped and fails with `tool_call_missing`.
 */
function afterReply(state: RunState, reply: Reply): Transition {
  const { messageId = '', text, toolCalls } = reply
  if (toolCalls.length === 0 && state.endOn !== undefined) {
    const message = `the reply calls no tool, and only the end tool ${state.endOn} ends the run`
    return fail(state, { name: 'LugosError', message, code: 'tool_call_missing' })
  }
  const next = withMessage(state, assistantMessage(reply))
  const kept = keepReply(next, reply)
  const held = state.streamText === 'held' && text !== ''
  const delta = held ? [emit({ type: 'text.delta', messageId, delta: text })] : []
  const saved = serializeRunState(next, { point: 'reply' })
  return saving(
    { point: 'reply', state: saved },
    { state: kept.state, commands: [...delta, ...kept.commands] },
  )
}

function keepReply(next: RunState, { text, toolCalls }: Reply): Transition {
  if (toolCalls.length > 0) return startTools(next, toolCalls)
  if (next.format.type === 'text') return end(next, text, text)
  try {
    const value: JsonValue = JSON.parse(text)
    return { state: next, commands: [{ type: 'check-output', value }] }
  } catch {
    return fail(next, invalidOutput('not valid JSON'))
  }
}

function invalidOutput(detail: string): SerializableError {
  return {
    name: 'LugosError',
    message: `the answer is not valid output: ${detail}`,
    code: 'output_invalid',
  }
}

/** The per-hook outcome table of a non-terminal middleware chain (ADR 0002, section 5). */
function decide(
  state: RunState,
  consult: Consult,
  decision: Decision,
  requestId: string,
  effect: Effect | undefined,
): Transition {
  if (decision.kind === 'interrupt' && consult.hook.startsWith('after')) {
    const message = `${consult.hook} cannot interrupt a run`
    return fail(state, { name: 'LugosConfigError', message, code: 'config_invalid' })
  }
  switch (consult.hook) {
    case 'beforeModel':
      if (decision.kind === 'proceed') return callModel(state)
      if (decision.kind === 'guide') return callModel(withFeedback(state, decision.feedback))
      if (decision.kind === 'deny') return finish(state, 'denied')
      return interrupt({ ...state, requests: [{ requestId, reason: decision.reason }] })
    case 'afterModel': {
      const reset: RunState = { ...state, reply: emptyReply }
      if (decision.kind === 'proceed') return afterReply(reset, state.reply)
      if (decision.kind === 'guide') return nextStep(withFeedback(reset, decision.feedback))
      return finish(reset, 'denied')
    }
    case 'beforeTool': {
      const { index, call } = consult
      if (decision.kind === 'proceed') return gate({ ...state, cleared: [...state.cleared, index] })
      if (decision.kind === 'deny' || decision.kind === 'guide') {
        return gate(withResult(state, index, decidedResult(call, decision)))
      }
      const request = { requestId, reason: decision.reason, call, ...(effect && { effect }) }
      return gate({ ...state, requests: [...state.requests, request] })
    }
    case 'afterTool': {
      const proceed = decision.kind === 'proceed'
      const result = proceed ? consult.result : decidedResult(consult.call, decision)
      const next = kept(state, consult.index, proceed && consult.end)
      return flushResults(withResult(next, consult.index, result))
    }
  }
}

function withFeedback(state: RunState, feedback: string): RunState {
  return withMessage(state, { role: 'user', content: [{ type: 'text', text: feedback }] })
}

function withMessage(state: RunState, message: Message): RunState {
  const messageBytes = state.messageBytes + jsonByteLength(message)
  return { ...state, messages: [...state.messages, message], messageBytes }
}

/** A denial becomes a denied result; guidance becomes the result's value. */
function decidedResult(call: ToolCall, decision: Decision): ToolResult {
  if (decision.kind === 'guide')
    return { callId: call.callId, name: call.name, kind: 'value', output: decision.feedback }
  return denied(call, decision.kind === 'deny' ? decision.reason : '')
}

function denied({ callId, name }: ToolCall, message: string): ToolResult {
  return { callId, name, kind: 'denied', output: { code: 'denied', message } }
}

function withResult(state: RunState, index: number, result: ToolResult): RunState {
  return {
    ...state,
    results: state.results.map((settled, at) => (at === index ? result : settled)),
  }
}

/**
 * Settles unknown names and invalid JSON at once. The other tool calls go to `beforeTool` when a
 * middleware implements it, else straight to the shell.
 */
function startTools(state: RunState, batch: readonly ToolCall[]): Transition {
  const cleared: number[] = []
  const results = batch.map((call, index): ToolResult | null => {
    if (!state.tools.some((tool) => tool.name === call.name)) {
      return errorResult(call, 'unknown_tool', `Unknown tool: ${call.name}`)
    }
    try {
      JSON.parse(call.input)
      cleared.push(index)
      return null
    } catch {
      return errorResult(call, 'input_invalid', 'Invalid input: not valid JSON')
    }
  })
  const calls = batch.map((call) => emit({ type: 'tool.call', call }))
  const next: RunState = { ...state, status: 'deciding', batch, results, emitted: 0, cleared }
  if (!state.hooks.includes('beforeTool')) {
    const ran = gate(next)
    return { state: ran.state, commands: [...calls, ...ran.commands] }
  }
  const flushed = flushResults({ ...next, cleared: [] })
  const consults = batch.flatMap((call, index): Command[] =>
    cleared.includes(index)
      ? [{ type: 'consult', hook: 'beforeTool', step: state.step, index, call }]
      : [],
  )
  return { state: flushed.state, commands: [...calls, ...flushed.commands, ...consults] }
}

/**
 * Once no `beforeTool` decision is outstanding, sends the cleared tool calls to the shell. On a
 * resume, `answers` holds the elicitation answers, and every cleared call is approved.
 */
function gate(state: RunState, answers?: { readonly [callId: string]: JsonValue }): Transition {
  const undecided = state.results.some((_, at) => open(state, at) && !state.cleared.includes(at))
  if (state.status !== 'deciding' || undecided) return { state, commands: [] }
  const calls = state.batch.flatMap(({ callId, name, input }, index) => {
    if (!state.cleared.includes(index)) return []
    const answer = answers?.[callId]
    const asked = { ...(answers && { approved: true }), ...(answer !== undefined && { answer }) }
    const key = `${state.runId}:${state.step}:${index}`
    return [{ ...asked, index, key, callId, name, input: edited(state, callId, input) }]
  })
  const flushed = flushResults({ ...state, status: 'tools', cleared: [] })
  const run: Command[] = calls.length === 0 ? [] : [{ type: 'run-tools', step: state.step, calls }]
  return { state: flushed.state, commands: [...flushed.commands, ...run] }
}

function settleTool(state: RunState, index: number, outcome: ToolOutcome): Transition {
  const call = state.batch[index]
  if (state.status !== 'tools' || call === undefined) return { state, commands: [] }
  if (outcome.type === 'approval') {
    const { requestId, effect, elicitation } = outcome
    const reason = `${call.name} needs ${elicitation ? 'an answer' : 'approval'}`
    const request = { requestId, reason, call, effect, ...(elicitation && { elicitation }) }
    return flushResults({ ...state, requests: [...state.requests, request] })
  }
  const editedInput = state.edits[call.callId]
  const result: ToolResult =
    outcome.type === 'returned'
      ? {
          callId: call.callId,
          name: call.name,
          kind: 'value',
          output:
            editedInput === undefined ? outcome.value : { editedInput, output: outcome.value },
        }
      : outcome.type === 'coded'
        ? errorResult(call, outcome.code, outcome.message)
        : outcome.type === 'threw'
          ? errorResult(call, 'tool_failed', `${outcome.error.name}: ${outcome.error.message}`)
          : errorResult(call, 'input_invalid', `Invalid input: ${outcome.issues.join('; ')}`)
  // Only a value the end tool returned can end the run; `afterTool` still decides last.
  const end = outcome.type === 'returned' && call.name === state.endOn && { value: outcome.value }
  if (!state.hooks.includes('afterTool')) {
    return flushResults(withResult(kept(state, index, end), index, result))
  }
  const consult: Consult = {
    type: 'consult',
    hook: 'afterTool',
    step: state.step,
    index,
    call,
    result,
    ...(end && { end }),
  }
  return { state, commands: [consult] }
}

/** Records an end value, unless a later call of the batch, in reply order, already did. */
function kept(state: RunState, index: number, end?: { readonly value: JsonValue } | false) {
  if (!end || (state.endOutput?.index ?? -1) > index) return state
  return { ...state, endOutput: { value: end.value, index } }
}

/** Emits settled results in call order; once the batch is complete, sends them to the model. */
function flushResults(state: RunState): Transition {
  const commands: Command[] = []
  let emitted = state.emitted
  for (let result = state.results[emitted]; result; result = state.results[++emitted]) {
    commands.push(emit({ type: 'tool.result', result }))
  }
  const waiting = state.results.some((_, at) => open(state, at))
  if (waiting) return { state: { ...state, emitted }, commands }
  const content = state.results.flatMap((result) =>
    result === null ? [] : [{ type: 'tool-result' as const, ...result }],
  )
  const answered = withMessage(state, { role: 'tool', content })
  // A recorded end value ends the run once the batch is flushed, before any step limit.
  const next =
    state.requests.length > 0
      ? interrupt({ ...state, emitted })
      : state.endOutput
        ? end(answered, state.endOutput.value, state.endOutput.value)
        : nextStep({ ...answered, batch: [], results: [], emitted: 0, edits: {} })
  return { state: next.state, commands: [...commands, ...next.commands] }
}

/** A tool call is open while it has no result and waits for no approval. */
function open(state: RunState, index: number): boolean {
  const callId = state.batch[index]?.callId
  return (
    state.results[index] === null &&
    !state.requests.some((request) => request.call?.callId === callId)
  )
}

/** Saves the interrupt state, then emits one `interrupt` per approval request with it. */
function interrupt(state: RunState): Transition {
  const saved = serializeRunState(state)
  const asked = state.requests.map((request) => emit({ type: 'interrupt', request, state: saved }))
  const ended = emit({ type: 'run.finished', stopReason: 'interrupted' })
  const then = { state: { ...state, status: 'finished' as const }, commands: [...asked, ended] }
  return saving({ point: 'interrupt', state: saved }, then)
}

/** The input a cleared tool call runs with: the approver's edit, else the model's. */
function edited(state: RunState, callId: string, input: string): unknown {
  return Object.hasOwn(state.edits, callId) ? state.edits[callId] : JSON.parse(input)
}

function errorResult(call: ToolCall, code: ToolErrorCode, message: string): ToolResult {
  return { callId: call.callId, name: call.name, kind: 'error', output: { code, message } }
}

/**
 * Places the loaded exchanges after the system message and before the run's input: a user
 * message, then an assistant message holding a string output as is, any other as its JSON text.
 */
function withHistory(state: RunState, exchanges: readonly ConversationExchange[]): RunState {
  const history = exchanges.flatMap(({ input, output }): Message[] => {
    const answer = typeof output === 'string' ? output : JSON.stringify(output)
    return [
      { role: 'user', content: [{ type: 'text', text: input }] },
      { role: 'assistant', content: [{ type: 'text', text: answer }] },
    ]
  })
  const messageBytes = history.reduce((sum, each) => sum + jsonByteLength(each), state.messageBytes)
  return { ...state, messages: state.messages.toSpliced(-1, 0, ...history), messageBytes }
}

/** Ends with `end`, after appending the exchange when the run belongs to a conversation. */
function end(state: RunState, output: unknown, stored: JsonValue): Transition {
  if (state.conversation === undefined) return finish(state, 'end', output, stored)
  const { id, input } = state.conversation
  const exchange = { runId: state.runId, input, output: stored }
  return { state, commands: [{ type: 'append-conversation', id, exchange, output }] }
}

/** Saves the end, with the output as JSON data (`parsed`), then emits `run.finished`. */
function finish(
  state: RunState,
  stopReason: StopReason,
  output?: unknown,
  parsed?: JsonValue,
): Transition {
  const event: AgentEvent =
    output === undefined
      ? { type: 'run.finished', stopReason }
      : { type: 'run.finished', stopReason, output }
  const end = parsed === undefined ? { stopReason } : { stopReason, output: parsed }
  const then = { state: { ...state, status: 'finished' as const }, commands: [emit(event)] }
  return saving({ point: 'end', state: serializeRunState(state), end }, then)
}

/**
 * Ends the run with `run.error`; a model call still in progress is charged first, unless its
 * request was never sent.
 */
function fail(state: RunState, error: SerializableError, sent = true): Transition {
  const charged = state.status === 'model' && sent ? charge(state) : { state, commands: [] }
  const failed = {
    state: { ...charged.state, status: 'finished' as const },
    commands: [emit({ type: 'run.error', error })],
  }
  const saved = saving(
    { point: 'end', state: serializeRunState(charged.state), end: { error } },
    failed,
  )
  return { state: saved.state, commands: [...charged.commands, ...saved.commands] }
}

// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C

import { MEDIA_TOKENS, outputAllowance } from './budget.ts'
import { inputParts } from './content.ts'
import type { ApprovalRequest, Approvals, CallApproval, Decision, Elicitation } from './decision.ts'
import type { SerializableError } from './errors.ts'
import { LugosConfigError, toSerializableError } from './errors.ts'
import type { AgentEvent, StopReason } from './events.ts'
import type { JsonValue } from './json.ts'
import { isJsonValue } from './json.ts'
import type { AssistantMessage, ContentPart, Message } from './messages.ts'
import type { ModelRequest, ModelStreamPart, PreparedRequest } from './model-call.ts'
import { messageLength, requestByteLength, requestBytes } from './model-call.ts'
import type {
  CheckpointPoint,
  ConversationExchange,
  Grant,
  Reply,
  RunState,
  SerializedRunState,
} from './run-state.ts'
import { emptyReply, serializeRunState } from './run-state.ts'
import type { Effect, ToolCall, ToolErrorCode, ToolResult } from './tool-call.ts'
import type { Usage } from './usage.ts'
import { addUsage, usageDetails, zeroUsage } from './usage.ts'

/**
 * A fact fed to `transition`: something that happened. Ids and times arrive here as values.
 * `aborted` means the run's signal fired outside a model call; `model-aborted`, during one.
 * A `start` with `approvals` resumes a restored state; a `decided` interrupt carries its id and,
 * for a `beforeTool` hook, the tool's effect.
 * `failed` means a model call, a hook or the output validator failed; `output-checked` gives the
 * validator's answer, valid when it has no issue, with the `parsed` JSON it was given. `loaded` and
 * `appended` are the conversation store's answers; a store that rejects gives `failed`.
 * `prepared` gives the request the `prepareModel` pipeline returned.
 */
export type LoopInput =
  | {
      readonly type: 'start'
      readonly runId: string
      readonly at: number
      readonly aborted?: boolean
      readonly approvals?: Approvals
      /** The id of the run's model, for `run.started`. */
      readonly model: string
      /** Continues from a checkpoint; `messageId` is for the kept reply's held text. */
      readonly recovering?: { readonly point: CheckpointPoint; readonly messageId: string }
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
  | {
      readonly type: 'tool-settled'
      readonly index: number
      readonly outcome: ToolOutcome
      /** The journal entry saved before the call executed. */
      readonly begun?: JournalEntry
      /** The question comes from the run of the tool: the call had begun. */
      readonly returned?: boolean
      /** It threw before the tool ran: the tool is missing, or its validation threw. */
      readonly early?: boolean
      /** The tool asks a form before it starts; see `hadBegun`. */
      readonly asksFirst?: boolean
    }
  | { readonly type: 'tool-checked'; readonly call: RunnableToolCall }
  | {
      readonly type: 'decided'
      readonly consult: Consult
      readonly decision: Decision
      readonly requestId?: string
      readonly effect?: Effect
    }
  | { readonly type: 'loaded'; readonly exchanges: readonly ConversationExchange[] }
  | { readonly type: 'prepared'; readonly request: PreparedRequest }
  | { readonly type: 'appended'; readonly output: unknown; readonly parsed: JsonValue }
  | { readonly type: 'saved' }
  | { readonly type: 'lease-lost' }
  | { readonly type: 'store-failed'; readonly message: string }

/**
 * How the shell's run of one tool call ended: validation, then execution, with the sum of the
 * usage the tool reported, if any. `attached` is tool content, its parts already checked.
 */
export type ToolOutcome = (
  | { readonly type: 'returned'; readonly value: JsonValue }
  | {
      readonly type: 'attached'
      readonly value: JsonValue
      readonly content: readonly ContentPart[]
    }
  | { readonly type: 'threw'; readonly error: SerializableError }
  | { readonly type: 'coded'; readonly code: ToolErrorCode; readonly message: string }
  | { readonly type: 'invalid'; readonly issues: readonly string[] }
  | {
      readonly type: 'approval'
      readonly requestId: string
      readonly effect: Effect
      readonly elicitation?: Elicitation
      readonly carry?: JsonValue
    }
  | {
      readonly type: 'unknown'
      readonly requestId: string
      readonly effect: Effect
      readonly idempotent: boolean
    }
  /** `authorize` refused the approved call, or gave no decision before its authorization lapsed. */
  | { readonly type: 'refused'; readonly reason: string }
  | { readonly type: 'held'; readonly reason: string }
) & { readonly usage?: Partial<Usage> }

/** A journal entry of a `write` or `external` tool call, by idempotency key. */
export type JournalEntry = {
  readonly key: string
  /** The approval that allowed this attempt: the `requestId` of an approved unknown-outcome request. */
  readonly attempt?: string
  /** Absent while the tool call's outcome is unknown. */
  readonly outcome?: Extract<
    ToolOutcome,
    { readonly type: 'returned' | 'attached' | 'coded' | 'threw' }
  >
}

/** How a run ended: its stop reason, with its output as JSON data for `end`, or its error. */
export type RunEnd =
  | { readonly stopReason: StopReason; readonly output?: JsonValue }
  | { readonly error: SerializableError }

/** What a save point writes (ADR 0008, section 2). */
export type Save =
  | { readonly point: CheckpointPoint | 'interrupt'; readonly state: SerializedRunState }
  | { readonly point: 'begin' | 'settle'; readonly entry: JournalEntry }
  | { readonly point: 'end'; readonly state: SerializedRunState; readonly end: RunEnd }

/**
 * A tool call the shell must validate and execute; `index` is its place in the batch. With an
 * `approval`, the shell asks `authorize` before the begin; without, the tool's `needsApproval` and
 * `elicitation`. `answer` is the content of an approved elicitation, passed to the tool as
 * `ctx.answer`, with its `carry`.
 */
export type RunnableToolCall = {
  readonly approval?: Omit<CallApproval, 'parties'>
  readonly answer?: JsonValue
  readonly carry?: JsonValue
  readonly index: number
  /** The idempotency key, `runId:step:index`, given to the tool as `ctx.idempotencyKey`. */
  readonly key: string
  /** The approval of an unknown outcome that allows this attempt. */
  readonly attempt?: string
  /** Set once its begin is saved: the shell executes it without asking again. */
  readonly begun?: JournalEntry
  /** The call may have run: the shell answers `unknown` without validating or executing it. */
  readonly unknown?: boolean
  readonly callId: string
  readonly name: string
  readonly input: unknown
}

/**
 * A request from `transition` to the shell; `check-output` validates the parsed final answer, and
 * `prepare-model` runs the `prepareModel` pipeline on the planned request of step `step`.
 * `append-conversation` is the commit point: once started, only the store's answer decides.
 * A `save` is never abortable, and no command is issued after it until it is applied.
 */
export type Command =
  | { readonly type: 'emit'; readonly event: AgentEvent }
  | { readonly type: 'save'; readonly save: Save }
  | { readonly type: 'call-model'; readonly request: Omit<ModelRequest, 'signal'> }
  | { readonly type: 'prepare-model'; readonly step: number; readonly request: PreparedRequest }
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
    case 'prepared':
      return prepared(state, input.request)
    case 'appended':
      return finish(state, 'end', input.output, input.parsed)
    case 'tool-checked':
      return begin(state, input.call)
    case 'tool-settled': {
      const { begun } = input
      const outcome = worded(state, input)
      const settled = settleTool(state, { ...input, outcome })
      // A journaled outcome reaches the run only once its settle is saved. One that says nothing of
      // an earlier start is not journaled: it would hide that the call may have run.
      const says = 'value' in outcome || 'code' in outcome || 'error' in outcome
      if (begun === undefined || !says || (input.early && mayHaveRun(state, input))) return settled
      return saving({ point: 'settle', entry: { ...begun, outcome } }, settled)
    }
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
  const { runId, at, approvals, model } = input
  const started = { ...state, runId, startedAt: at }
  const began: AgentEvent = { type: 'run.started', runId, agent: state.agent, model }
  // A run aborted before it starts saves nothing.
  if (input.aborted === true) {
    return ended(started, began, { type: 'run.finished', stopReason: 'aborted' })
  }
  const next: Transition = input.recovering
    ? recover(started, input.recovering)
    : approvals
      ? resume(started, approvals)
      : firstStep(started)
  const then = { state: next.state, commands: [emit(began), ...next.commands] }
  return approvals ? then : checkpoint('created', started, then)
}

/** A new run's first step: a conversation run loads its history first. */
function firstStep(state: RunState): Transition {
  const id = state.conversation?.id
  return id === undefined
    ? nextStep(state)
    : { state, commands: [{ type: 'load-conversation', id }] }
}

/** Continues from the latest checkpoint after a process death (ADR 0008, section 5). */
function recover(
  state: RunState,
  { point, messageId }: NonNullable<Extract<LoopInput, { type: 'start' }>['recovering']>,
): Transition {
  if (point === 'created') return firstStep(state)
  if (point === 'model') {
    // The lost model call was sent: it is charged its recomputed worst case and is not a step.
    // A prepared request is not saved: the untransformed one is charged, without the fit test.
    const budget = state.prepares ? { ...state.budget, maxInputTokens: Infinity } : state.budget
    const worstCase = nextCall({ ...state, budget })?.worstCase ?? state.worstCase
    const charged = charge({ ...state, worstCase })
    const next = nextStep({ ...charged.state, step: state.step - 1 })
    return { state: next.state, commands: [...charged.commands, ...next.commands] }
  }
  const last = state.messages.at(-1)
  const parts = last?.role === 'assistant' ? last.content : []
  const text = parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('')
  const toolCalls = parts.flatMap((part) =>
    part.type === 'tool-call' ? [{ callId: part.callId, name: part.name, input: part.input }] : [],
  )
  return continueReply(state, { messageId, text, toolCalls })
}

/** Saves a checkpoint of `state` at `point`; the commands of `then` wait until it is applied. */
function checkpoint(point: CheckpointPoint, state: RunState, then: Transition): Transition {
  return saving({ point, state: serializeRunState(state, point) }, then)
}

/** Finishes the run with these last events. */
function ended(state: RunState, ...events: AgentEvent[]): Transition {
  return { state: { ...state, status: 'finished' }, commands: events.map(emit) }
}

/** Issues a save; the commands of `then` wait in the state until it is applied. */
function saving(save: Save, then: Transition): Transition {
  const after = [...then.commands, ...then.state.after]
  return { state: { ...then.state, after }, commands: [{ type: 'save', save }] }
}

/**
 * Ends an execution whose save was fenced out or failed, without saving again; `run.started`
 * still comes first when the created save held it. A failed save still reports the usage held
 * behind it; a fenced one leaves it to the execution that holds the run (ADR 0020 §3).
 */
function unsaved(
  state: RunState,
  input: Extract<LoopInput, { type: 'lease-lost' | 'store-failed' }>,
): Transition {
  const kept = input.type === 'store-failed' ? ['run.started', 'usage'] : ['run.started']
  const held = state.after.flatMap((each) =>
    each.type === 'emit' && kept.includes(each.event.type) ? [each.event] : [],
  )
  const error: SerializableError =
    input.type === 'store-failed'
      ? { name: 'LugosError', message: input.message, code: 'run_store_failed' }
      : { name: 'LugosError', message: 'another execution holds the run', code: 'lease_lost' }
  return ended({ ...state, after: [] }, ...held, { type: 'run.error', error })
}

/**
 * Answers the approval requests of a restored state, then continues where the run stopped. An
 * edited input replaces the model's for the tool call only; the transcript keeps the original.
 */
function resume(state: RunState, approvals: Approvals): Transition {
  const [first] = state.requests
  let next: RunState = { ...state, status: 'deciding', requests: [], cleared: [] }
  if (first !== undefined && first.call === undefined) {
    const answer = approvals[first.requestId]
    if (answer?.answer !== 'approved') return finish(next, 'denied')
    // The hook decides again when the authorization of its interrupt has lapsed.
    return answer.lapsed ? nextStep(next) : callModel(next)
  }
  for (const request of state.requests) {
    const index = state.batch.findIndex((call) => call.callId === request.call?.callId)
    const call = state.batch[index]
    const answer = approvals[request.requestId]
    if (call === undefined) continue
    if (answer?.answer !== 'approved') {
      // A denied retry tells the model that the call may have run (ADR 0008, section 4).
      const reason = answer?.reason ?? 'The approver denied this call.'
      const result = request.outcomeUnknown
        ? errorResult(call, 'tool_outcome_unknown', reason)
        : denied(call, reason)
      next = withResult(next, index, result)
      continue
    }
    const grant: Grant = { request, answer, begun: entryOf(next, index) !== undefined }
    // A question about an edited call holds the edited input, and its retry keeps it.
    const kept = answer.input === undefined && request.call?.input !== call.input
    const input = kept ? heldInput(request) : answer.input
    const edits = input === undefined ? next.edits : { ...next.edits, [call.callId]: input }
    // The attempt that returned an answered form is over, so its begin hides no earlier effect.
    const over = request.elicitation && !request.outcomeUnknown && keyOf(next, index)
    const journal = next.journal.filter(
      ({ key, attempt, outcome }) => key !== over || outcome || attempt === request.requestId,
    )
    const granted = { ...next.granted, [index]: grant }
    next = { ...next, cleared: [...next.cleared, index], edits, journal, granted }
  }
  return gate(next)
}

/** What the shell gets of a grant: the approval that allows the start. */
function approvalOf({ request, answer }: Grant): Pick<RunnableToolCall, 'approval'> {
  const { approver, authorization } = answer
  const given = { ...(approver && { approver }), ...(authorization && { authorization }) }
  return { approval: { requestId: request.requestId, ...given } }
}

/** The input a request holds. The model's never replaces one that cannot be read back. */
function heldInput({ requestId, call }: ApprovalRequest): JsonValue {
  try {
    return JSON.parse(call?.input ?? '')
  } catch {
    throw new LugosConfigError(`the input approval request ${requestId} holds is not valid JSON`)
  }
}

/** Starts the next step, unless the run has used all its steps; `beforeModel` runs first. */
function nextStep(state: RunState): Transition {
  if (state.step >= state.budget.maxSteps) return finish(state, 'max_steps')
  if (!state.hooks.includes('beforeModel')) return callModel(state)
  const consult: Consult = { type: 'consult', hook: 'beforeModel', step: state.step + 1 }
  return { state: { ...state, status: 'deciding' }, commands: [consult] }
}

/**
 * The next model call's request and worst case, or nothing when the worst case does not fit the
 * remaining budget. The input bound excludes `maxOutputTokens`. The messages and tools are the
 * state's, or those of a prepared request.
 */
function nextCall(state: RunState, prepared: PreparedRequest = state) {
  const input = {
    messages: prepared.messages,
    tools: prepared.tools,
    toolChoice: state.toolChoice,
    responseFormat: state.format,
  }
  const inputTokens =
    prepared === state
      ? requestBytes(input, state.messageBytes)
      : requestByteLength(input, { mediaTokens: mediaTokens(state) })
  const allowed = outputAllowance(state.budget, state.usage, inputTokens)
  if (allowed < 1) return undefined
  const bounded = Number.isFinite(allowed)
  const request = bounded ? { ...input, maxOutputTokens: allowed } : input
  return { request, worstCase: { inputTokens, outputTokens: bounded ? allowed : 0 } }
}

/**
 * Calls the model, unless the call's worst case does not fit the remaining budget. With a
 * preparing middleware, the planned request goes through its pipeline first, once the budget
 * checks that do not depend on the request pass: an output token and an input token left.
 */
function callModel(state: RunState): Transition {
  if (!state.prepares) return send(state, nextCall(state))
  if (outputAllowance(state.budget, state.usage, 1) < 1) return finish(state, 'budget')
  const { messages, tools } = state
  const prepare: Command = {
    type: 'prepare-model',
    step: state.step + 1,
    request: { messages, tools },
  }
  return { state: { ...state, status: 'deciding' }, commands: [prepare] }
}

/** System messages, with their indexes, as one comparable text. */
const systemOf = (messages: readonly Message[]) =>
  JSON.stringify(
    messages.flatMap((message, at) => (message.role === 'system' ? [at, message] : [])),
  )

/**
 * Checks a prepared request (ADR 0016, section 3), then calls the model with it: its system
 * messages unchanged, each of its tools one of the agent's specs, its worst case within budget.
 */
function prepared(state: RunState, request: PreparedRequest): Transition {
  const specs = state.tools.map((spec) => JSON.stringify(spec))
  const shaped = Array.isArray(request.messages) && Array.isArray(request.tools)
  const invented = shaped && request.tools.find((spec) => !specs.includes(JSON.stringify(spec)))
  const check = !shaped
    ? 'its messages and tools must be arrays'
    : systemOf(request.messages) !== systemOf(state.messages)
      ? 'its system messages changed'
      : invented && `a tool spec is not one of the agent's: ${invented.name}`
  if (!check) {
    const offered = request.tools.map((spec) => spec.name)
    return send({ ...state, offered }, nextCall(state, request))
  }
  const message = `the prepared request is invalid: ${check}`
  return fail(state, { name: 'LugosError', message, code: 'request_invalid' })
}

/** Sends a planned model call, the next step, or finishes with `budget` when it does not fit. */
function send(state: RunState, planned: ReturnType<typeof nextCall>): Transition {
  if (planned === undefined) return finish(state, 'budget')
  const { request, worstCase } = planned
  const next: RunState = { ...state, status: 'model', step: state.step + 1, worstCase }
  const call: Command = { type: 'call-model', request }
  const started = emit({ type: 'step.started', step: next.step })
  return checkpoint('model', next, { state: next, commands: [started, call] })
}

function receivePart(state: RunState, messageId: string, part: ModelStreamPart): Transition {
  const reply = { ...state.reply, messageId }
  switch (part.type) {
    case 'provider-data': {
      if (!isJsonValue(part.data)) {
        const message = 'the model reply holds provider data that is not JSON'
        return fail(state, { name: 'LugosError', message, code: 'provider_data_invalid' })
      }
      const kept = { type: part.type, source: part.source, data: part.data }
      const providerData = [...(reply.providerData ?? []), kept]
      return { state: { ...state, reply: { ...reply, providerData } }, commands: [] }
    }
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

/** Charges the current model call; the call is then over, so the state leaves `model`. */
function charge(state: RunState): Transition {
  const charged = charging(state, state.reply.usage, state.worstCase)
  const next: RunState = { ...charged.state, status: 'deciding', reply: emptyReply }
  return { state: next, commands: charged.commands }
}

/**
 * Charges reported usage: each count replaced by its worst case when it is missing or not a
 * non-negative integer. A detail count is copied only when it is one; otherwise it is dropped,
 * and never estimated. A report marked `estimated` stays so.
 */
function charging(state: RunState, reported: Partial<Usage> | undefined, worstCase: Usage) {
  const inputTokens = counted(reported?.inputTokens)
  const outputTokens = counted(reported?.outputTokens)
  const totals: Usage =
    inputTokens !== undefined && outputTokens !== undefined
      ? { inputTokens, outputTokens }
      : {
          inputTokens: inputTokens ?? worstCase.inputTokens,
          outputTokens: outputTokens ?? worstCase.outputTokens,
          estimated: true,
        }
  const details = usageDetails.flatMap((key) => {
    const tokens = counted(reported?.[key])
    return tokens === undefined ? [] : [[key, tokens] as const]
  })
  const marked = reported?.estimated === true && { estimated: true }
  const usage: Usage = { ...totals, ...Object.fromEntries(details), ...marked }
  const next: RunState = { ...state, usage: addUsage(state.usage, usage) }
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

function assistantMessage({ providerData = [], text, toolCalls }: Reply): AssistantMessage {
  return {
    role: 'assistant',
    content: [
      ...providerData,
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
  if (reply.toolCalls.length === 0 && state.endOn !== undefined) {
    const message = `the reply calls no tool, and only the end tool ${state.endOn} ends the run`
    return fail(state, { name: 'LugosError', message, code: 'tool_call_missing' })
  }
  const next = withMessage(state, assistantMessage(reply))
  return checkpoint('reply', next, continueReply(next, reply))
}

/** Continues from a kept reply: its held text, then its tool calls or its output. */
function continueReply(next: RunState, reply: Reply): Transition {
  const kept = keepReply(next, reply)
  const { messageId = '', text } = reply
  if (next.streamText !== 'held' || text === '') return kept
  const delta = emit({ type: 'text.delta', messageId, delta: text })
  return { state: kept.state, commands: [delta, ...kept.commands] }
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
      // A recovery asks the hook again: its answer changes no saved outcome, and what it refuses
      // of a begun call may have run (ADR 0008, section 5).
      const entry = entryOf(state, index)
      if (decision.kind === 'proceed' || entry?.outcome) {
        return gate({ ...state, cleared: [...state.cleared, index] })
      }
      if (decision.kind === 'deny' || decision.kind === 'guide') {
        const text = decision.kind === 'deny' ? decision.reason : decision.feedback
        const unknown = entry && errorResult(call, 'tool_outcome_unknown', text)
        return gate(withResult(state, index, unknown ?? decidedResult(call, decision)))
      }
      const unknown = entry && { outcomeUnknown: { key: entry.key } }
      const { reason } = decision
      const request = { requestId, reason, call, ...(effect && { effect }), ...unknown }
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
  const messageBytes = state.messageBytes + messageLength(message, mediaTokens(state))
  return { ...state, messages: [...state.messages, message], messageBytes }
}

/** What the input bound counts for each media part of the run. */
const mediaTokens = (state: RunState) => state.budget.mediaTokens ?? MEDIA_TOKENS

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
 * Refuses unknown names, tools the step did not offer and invalid JSON at once, unless the journal
 * says that the call began in an earlier process, which had the tool: its saved outcome is used, or
 * its outcome is unknown (ADR 0008, section 5). The other tool calls go to `beforeTool` when a
 * middleware implements it, else straight to the shell.
 */
function startTools(state: RunState, batch: readonly ToolCall[]): Transition {
  const cleared: number[] = []
  const saved: number[] = []
  const results = batch.map((call, index): ToolResult | null => {
    const refusal = refusalOf(state, call)
    const entry = entryOf(state, index)
    if (refusal === undefined) cleared.push(index)
    else if (entry?.outcome) saved.push(index)
    else {
      const code = entry ? 'tool_outcome_unknown' : refusal.code
      return errorResult(call, code, refusal.message)
    }
    return null
  })
  const calls = batch.map((call) => emit({ type: 'tool.call', call }))
  const next: RunState = {
    ...state,
    status: 'deciding',
    batch,
    results,
    emitted: 0,
    cleared: [...cleared, ...saved],
    granted: {},
  }
  if (!state.hooks.includes('beforeTool') || cleared.length === 0) {
    const ran = gate(next)
    return { state: ran.state, commands: [...calls, ...ran.commands] }
  }
  const flushed = flushResults({ ...next, cleared: saved })
  const consults = batch.flatMap((call, index): Command[] =>
    cleared.includes(index)
      ? [{ type: 'consult', hook: 'beforeTool', step: state.step, index, call }]
      : [],
  )
  return { state: flushed.state, commands: [...calls, ...flushed.commands, ...consults] }
}

/** Why a tool call cannot go to `beforeTool` nor to the shell, if it cannot. */
function refusalOf(state: RunState, { name, input }: ToolCall) {
  if (!state.tools.some((tool) => tool.name === name))
    return { code: 'unknown_tool', message: `Unknown tool: ${name}` } as const
  if (state.offered && !state.offered.includes(name))
    return { code: 'tool_not_offered', message: `Tool not offered at this step: ${name}` } as const
  try {
    JSON.parse(input)
    return undefined
  } catch {
    return { code: 'input_invalid', message: 'Invalid input: not valid JSON' } as const
  }
}

/**
 * Once no `beforeTool` decision is outstanding, sends the cleared tool calls to the shell, but
 * settles those whose outcome the journal holds. On a resume, every cleared call has its grant.
 */
function gate(state: RunState): Transition {
  const undecided = state.results.some((_, at) => open(state, at) && !state.cleared.includes(at))
  if (state.status !== 'deciding' || undecided) return { state, commands: [] }
  const calls: RunnableToolCall[] = []
  const journaled: [number, ToolOutcome][] = []
  for (const [index, call] of state.batch.entries()) {
    if (!state.cleared.includes(index)) continue
    const entry = entryOf(state, index)
    if (entry?.outcome) {
      journaled.push([index, entry.outcome])
      continue
    }
    const grant = state.granted[index]
    const { request, answer } = grant ?? {}
    // An approved ask allows one attempt, as an approved retry does (ADR 0010, section 4).
    const attempt = (request?.outcomeUnknown || request?.elicitation) && request.requestId
    // A begun call may have run: only an approval not yet attempted runs it again, if it is valid.
    const began = entry !== undefined && (attempt === undefined || entry.attempt === attempt)
    const asked = {
      ...(grant && approvalOf(grant)),
      ...(answer?.content !== undefined && { answer: answer.content }),
      ...(request?.carry !== undefined && { carry: request.carry }),
    }
    const retry = began || answer?.lapsed ? { unknown: true } : attempt && { attempt }
    calls.push({ ...runnable(state, index, call), ...asked, ...retry })
  }
  // The cleared indexes stay until the next batch or resume replaces them: `interrupt` reads them
  // to tell the requests raised while the tools run apart.
  let next = flushResults({ ...state, status: 'tools' })
  for (const [index, outcome] of journaled) {
    const settled = settleTool(next.state, { index, outcome })
    next = { state: settled.state, commands: [...next.commands, ...settled.commands] }
  }
  const run: Command[] = calls.length === 0 ? [] : [{ type: 'run-tools', step: state.step, calls }]
  return { state: next.state, commands: [...next.commands, ...run] }
}

/** The idempotency key of a tool call of the current batch. */
function keyOf(state: RunState, index: number): string {
  return `${state.runId}:${state.step}:${index}`
}

/** What the journal held of a tool call of the current batch when this execution started. */
function entryOf(state: RunState, index: number): JournalEntry | undefined {
  return state.journal.find(({ key }) => key === keyOf(state, index))
}

/** A tool call of the batch as the shell runs it. */
function runnable(state: RunState, index: number, call: ToolCall): RunnableToolCall {
  const { callId, name, input } = call
  return { index, key: keyOf(state, index), callId, name, input: edited(state, callId, input) }
}

/** Saves the begin of a checked `write` or `external` tool call, then has the shell execute it. */
function begin(state: RunState, call: RunnableToolCall): Transition {
  const entry = { key: call.key, ...(call.attempt && { attempt: call.attempt }) }
  const execute: Command = {
    type: 'run-tools',
    step: state.step,
    calls: [{ ...call, begun: entry }],
  }
  return saving({ point: 'begin', entry }, { state, commands: [execute] })
}

type Settled = Pick<
  Extract<LoopInput, { readonly type: 'tool-settled' }>,
  'index' | 'outcome' | 'returned' | 'early' | 'asksFirst'
>

/** Settles a tool call, after charging its reported usage: a missing count is zero, its worst case. */
function settleTool(state: RunState, settled: Settled): Transition {
  const { usage } = settled.outcome
  if (usage === undefined || state.status !== 'tools') return settle(state, settled)
  const charged = charging(state, { ...zeroUsage, ...usage }, zeroUsage)
  const next = settle(charged.state, settled)
  return { state: next.state, commands: [...charged.commands, ...next.commands] }
}

/**
 * Whether the call had begun before the question its grant answers. The request says so, as an
 * unknown outcome or as a form the tool returned, with its `carry` or with `began`. A request saved
 * before `began` existed says it by the begin in the journal, or by the form of a tool that asks
 * none before it starts. A `read` tool has no effect to tell.
 */
function hadBegun({ request, begun }: Grant, asksFirst: boolean): boolean {
  if (request.outcomeUnknown || request.began || begun) return true
  if (request.elicitation === undefined || request.effect === 'read') return false
  return request.carry !== undefined || !asksFirst
}

/** Whether the call may have run before this attempt, by the journal or by what its grant answers. */
export function mayHaveRun(
  state: RunState,
  { index, asksFirst = false }: Pick<Settled, 'index' | 'asksFirst'>,
): boolean {
  const grant = state.granted[index]
  return entryOf(state, index) !== undefined || (grant !== undefined && hadBegun(grant, asksFirst))
}

/** The codes that do not say that nothing happened. */
const openCodes: readonly string[] = ['tool_timeout', 'output_invalid', 'tool_outcome_unknown']

/**
 * The outcome in the words that the model reads and the journal keeps. Any other code than those of
 * `openCodes` would hide the possible effect of an earlier attempt, so that the result says it
 * instead, with the same message; a tool that had only stopped to ask its form, and now runs on, has
 * none to tell. The end tool gives the run's output, which is JSON: tool content cannot be one.
 */
function worded(state: RunState, settled: Settled): ToolOutcome {
  const { index, outcome, early } = settled
  const content = outcome.type === 'attached' && state.batch[index]?.name === state.endOn
  const failure = content
    ? 'the end tool cannot return tool content: the run output is JSON'
    : outcome.type === 'threw'
      ? `${outcome.error.name}: ${outcome.error.message}`
      : outcome.type === 'coded' && !openCodes.includes(outcome.code) && outcome.message
  if (failure === false) return outcome
  const { usage } = outcome
  const failed = { type: 'coded', message: failure, ...(usage && { usage }) } as const
  const earlier = entryOf(state, index) ?? state.granted[index]?.request.outcomeUnknown
  if (early ? mayHaveRun(state, settled) : earlier)
    return { ...failed, code: 'tool_outcome_unknown' }
  return content ? { ...failed, code: 'tool_failed' } : outcome
}

function settle(state: RunState, settled: Settled): Transition {
  const { index, outcome, returned } = settled
  const call = state.batch[index]
  if (state.status !== 'tools' || call === undefined) return { state, commands: [] }
  const { callId, name } = call
  const editedInput = Object.hasOwn(state.edits, callId) ? state.edits[callId] : undefined
  const key = keyOf(state, index)
  const entry = entryOf(state, index)
  // A question about the call shows the input it runs with.
  const shown = editedInput === undefined ? call : { ...call, input: JSON.stringify(editedInput) }
  const grant = state.granted[index]
  const ask = (
    { requestId, effect }: Extract<ToolOutcome, { readonly requestId: string }>,
    reason: string,
    { elicitation, carry, began }: Pick<ApprovalRequest, 'elicitation' | 'carry' | 'began'>,
  ) => {
    const asked = { ...(elicitation && { elicitation }), ...(carry !== undefined && { carry }) }
    // A begin loaded from the journal may have run, whatever this attempt asks.
    const unknown = (entry || grant?.request.outcomeUnknown) && { outcomeUnknown: { key } }
    const ran = began && effect !== 'read' && { began }
    const request = { requestId, reason, call: shown, effect, ...asked, ...unknown, ...ran }
    return flushResults({ ...state, requests: [...state.requests, request] })
  }
  if (outcome.type === 'approval') {
    const reason = `${name} needs ${outcome.elicitation ? 'an answer' : 'approval'}`
    return ask(outcome, reason, {
      ...outcome,
      ...(returned && outcome.carry === undefined && { began: true }),
    })
  }
  if (outcome.type === 'unknown') {
    if (grant?.answer.lapsed) {
      // A tool declared `read` since then does not hide the effect its call may have had.
      const { effect } = outcome.effect === 'read' ? { ...outcome, ...grant.request } : outcome
      return ask({ ...outcome, effect }, `the authorization of ${name} has lapsed`, grant.request)
    }
    if (!outcome.idempotent) return ask(outcome, `${name} may have run: its outcome is unknown`, {})
    // An idempotent tool runs again with the same key, as part of the attempt that began; any
    // other call waits for a human. A start that an approval allows is checked again.
    const attempt = entry?.attempt && { attempt: entry.attempt }
    const again = { ...runnable(state, index, call), ...attempt, ...(grant && approvalOf(grant)) }
    if (grant === undefined) return begin(state, again)
    return { state, commands: [{ type: 'run-tools', step: state.step, calls: [again] }] }
  }
  // `denied` would hide an effect: a call that may have run says so instead.
  const unknown = mayHaveRun(state, settled)
  if (outcome.type === 'refused' || outcome.type === 'held') {
    const { reason } = outcome
    const refused = unknown
      ? errorResult(call, 'tool_outcome_unknown', reason)
      : denied(call, reason)
    const held = outcome.type === 'held' && grant?.request
    // The stored answer of a held request serves the next resume.
    const then = held
      ? { ...state, requests: [...state.requests, { ...held, held: (held.held ?? 0) + 1 }] }
      : withResult(state, index, refused)
    const next = flushResults(then)
    const decision: Decision = { kind: held ? 'interrupt' : 'deny', reason }
    const about = grant && { requestId: grant.request.requestId }
    const noted = emit({ type: 'decision', hook: 'authorize', decision, ...about })
    return { state: next.state, commands: [noted, ...next.commands] }
  }
  const output = (value: JsonValue) =>
    editedInput === undefined ? value : { editedInput, output: value }
  const result: ToolResult =
    outcome.type === 'attached'
      ? { callId, name, kind: 'content', output: output(outcome.value), content: outcome.content }
      : outcome.type === 'returned'
        ? { callId, name, kind: 'value', output: output(outcome.value) }
        : outcome.type === 'coded'
          ? errorResult(call, outcome.code, outcome.message)
          : outcome.type === 'threw'
            ? errorResult(call, 'tool_failed', `${outcome.error.name}: ${outcome.error.message}`)
            : errorResult(
                call,
                unknown ? 'tool_outcome_unknown' : 'input_invalid',
                `Invalid input: ${outcome.issues.join('; ')}`,
              )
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

/**
 * Saves the interrupt state, then emits one `interrupt` per approval request with it. The requests
 * `beforeTool` raised and those `authorize` held come first, in call order, with their own ids;
 * those raised while the tools ran follow in call order, with the ids drawn for them in draw
 * order, whatever the settle order (ADR 0020 §2).
 */
function interrupt(state: RunState): Transition {
  const at = ({ call }: ApprovalRequest) =>
    state.batch.findIndex((each) => each.callId === call?.callId)
  const ran = (request: ApprovalRequest) =>
    state.cleared.includes(at(request)) &&
    state.granted[at(request)]?.request.requestId !== request.requestId
  // Settled calls reach the core in the order their ids were drawn: the shell draws an id just
  // before it settles the call, and feeds the settled calls in the order they settled.
  const drawn = state.requests.filter(ran)
  const sorted = drawn.toSorted((a, b) => at(a) - at(b))
  const requests = [
    ...state.requests.filter((request) => !ran(request)).toSorted((a, b) => at(a) - at(b)),
    ...sorted.map((request, n) => {
      const requestId = drawn[n]?.requestId
      if (requestId === undefined) throw new Error('lugos defect: a request without a drawn id')
      return { ...request, requestId }
    }),
  ]
  const saved = serializeRunState({ ...state, requests })
  const asked = requests.map((request) => ({
    type: 'interrupt' as const,
    request,
    state: saved,
  }))
  const then = ended({ ...state, requests }, ...asked, {
    type: 'run.finished',
    stopReason: 'interrupted',
  })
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
 * message holding a text input as one text part and parts as they are, then an assistant message
 * holding a string output as is, any other as its JSON text.
 */
function withHistory(state: RunState, exchanges: readonly ConversationExchange[]): RunState {
  const history = exchanges.flatMap(({ input, output }): Message[] => {
    const answer = typeof output === 'string' ? output : JSON.stringify(output)
    return [
      { role: 'user', content: inputParts(input) },
      { role: 'assistant', content: [{ type: 'text', text: answer }] },
    ]
  })
  const messageBytes = history.reduce(
    (sum, each) => sum + messageLength(each, mediaTokens(state)),
    state.messageBytes,
  )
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
  return saving({ point: 'end', state: serializeRunState(state), end }, ended(state, event))
}

/**
 * Ends the run with `run.error`; a model call still in progress is charged first, unless its
 * request was never sent.
 */
function fail(state: RunState, error: SerializableError, sent = true): Transition {
  const charged = state.status === 'model' && sent ? charge(state) : { state, commands: [] }
  const failed = ended(charged.state, { type: 'run.error', error })
  const end = { point: 'end' as const, state: serializeRunState(charged.state), end: { error } }
  const saved = saving(end, failed)
  return { state: saved.state, commands: [...charged.commands, ...saved.commands] }
}

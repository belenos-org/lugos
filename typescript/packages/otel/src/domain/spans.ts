// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Spans as a pure fold over a run's events (ADR 0010, section 5): each event and the time it was
// observed give the next state and the span operations to apply. The runtime applies them to the
// caller's tracer; this file knows nothing of OpenTelemetry's API.
import type { AgentEvent, JsonValue, RunInput } from '@lugos/core'

/** The version of the GenAI semantic conventions the spans follow. */
export const GEN_AI_SEMCONV = 'v0.1.0'

// Attribute names of semantic-conventions-genai v0.1.0, copied rather than imported.
const OPERATION = 'gen_ai.operation.name'
const PROVIDER = 'gen_ai.provider.name'
const MODEL = 'gen_ai.request.model'
const STREAM = 'gen_ai.request.stream'
const AGENT = 'gen_ai.agent.name'
const AGENT_ID = 'gen_ai.agent.id'
const CONVERSATION = 'gen_ai.conversation.id'
const FIRST_CHUNK = 'gen_ai.response.time_to_first_chunk'
const INPUT_TOKENS = 'gen_ai.usage.input_tokens'
const OUTPUT_TOKENS = 'gen_ai.usage.output_tokens'
const PROMPT_NAME = 'gen_ai.prompt.name'
const PROMPT_VERSION = 'gen_ai.prompt.version'
/** The detail counts of a model call's usage and their recommended inference-span attributes. */
const DETAILS = [
  ['cachedInputTokens', 'gen_ai.usage.cache_read.input_tokens'],
  ['cacheWriteInputTokens', 'gen_ai.usage.cache_write.input_tokens'],
  ['reasoningTokens', 'gen_ai.usage.reasoning.output_tokens'],
] as const
const TOOL_NAME = 'gen_ai.tool.name'
const TOOL_CALL_ID = 'gen_ai.tool.call.id'
const TOOL_TYPE = 'gen_ai.tool.type'
const ERROR_TYPE = 'error.type'
const INPUT_MESSAGES = 'gen_ai.input.messages'
const OUTPUT_MESSAGES = 'gen_ai.output.messages'
const TOOL_ARGUMENTS = 'gen_ai.tool.call.arguments'
const TOOL_RESULT = 'gen_ai.tool.call.result'
// lugos's own attributes, outside the gen_ai namespace.
const RUN_ID = 'lugos.run.id'
const STEP = 'lugos.step'
const STOP_REASON = 'lugos.stop_reason'
const RESULT_KIND = 'lugos.tool.result'
const REQUESTED_NAME = 'lugos.tool.requested_name'
const INTERRUPTED = 'lugos.interrupted'
const RESUMED = 'lugos.resumed'

export type Attributes = { readonly [key: string]: unknown }

/** Where a recorded text comes from: the run's input or output, a tool call or a tool result. */
export type RedactWhere = 'user' | 'assistant' | 'tool.arguments' | 'tool.result'

/** The caller's redaction: `text` with what must not be recorded replaced. Synchronous. */
export type Redact = (text: string, where: RedactWhere) => string

/**
 * A span operation, keyed `agent`, `chat:<step>` or `tool:<callId>`, at a time in ms. A start
 * names the span and gives its kind; an end tells whether its status is ERROR.
 */
export type SpanOp = {
  readonly key: string
  readonly attributes: Attributes
  readonly at: number
} & (
  | { readonly op: 'start'; readonly name: string; readonly kind: 'internal' | 'client' }
  | { readonly op: 'set' }
  | { readonly op: 'end'; readonly failed: boolean }
)

export type TraceState = {
  readonly content: 'none' | 'span'
  readonly input?: RunInput | undefined
  readonly conversation?: string | undefined
  /** The caller's agent id, and the caller's attributes of the agent span (ADR 0012, section 5). */
  readonly agentId?: string | undefined
  readonly runAttributes?: Attributes | undefined
  /** The caller's prompt, recorded on each `chat` span only. */
  readonly prompt?: { readonly name: string; readonly version: string } | undefined
  /** The caller's redaction of recorded content (ADR 0016, section 9). */
  readonly redact?: Redact | undefined
  /** `gen_ai.agent.name`, `gen_ai.agent.id` and `gen_ai.conversation.id`, on every span. */
  readonly shared: Attributes
  readonly model?: { readonly provider: string; readonly name: string }
  /** The keys of the open spans, in the order they started. */
  readonly open: readonly string[]
  readonly chat?: { readonly key: string; readonly at: number; readonly chunked: boolean }
  readonly tokens: { readonly input: number; readonly output: number }
}

// The fold's own state, kept out of the exported `TraceState`: the spans it holds back. Only
// `spans` reads or writes these fields; a `TraceState` from `traceState` has neither.
type State = TraceState & {
  // The model call that just ended, its `end` held until the next event: a `run.error` right
  // after it is the model call's own failure, as the metric fold reads it.
  readonly held?: Readonly<{ key: string; attributes: Attributes; at: number; estimated: boolean }>
  // The tool calls whose span waits for their result, by span key: the result tells whether the
  // name is one of the agent's tools, and so whether the span may carry it.
  readonly pending?: Readonly<Record<string, Pending>>
}

// A tool call's span, not started yet: its name, attributes and start time.
type Pending = Readonly<{ name: string; attributes: Attributes; at: number }>

// The refusals of a tool name the model gave: model output, recorded only with content. The
// metric fold keeps the same list and value (metrics.ts), unexported in both modules so that
// they stay out of the package's declarations.
const REFUSED = ['unknown_tool', 'tool_not_offered']
// The value of `gen_ai.tool.name` for a name that is none of the agent's tools.
const OTHER_TOOL = '_OTHER'

type Step = { readonly state: TraceState; readonly ops: readonly SpanOp[] }
type Folded = { readonly state: State; readonly ops: readonly SpanOp[] }

/** The state before a run's first event; `input` and `conversation` are the run's. */
export function traceState(
  options: Pick<
    TraceState,
    'content' | 'input' | 'conversation' | 'agentId' | 'runAttributes' | 'prompt' | 'redact'
  >,
): TraceState {
  return { ...options, shared: {}, open: [], tokens: { input: 0, output: 0 } }
}

// The run's own failures after a complete reply: the model call itself succeeded. The metric
// fold keeps the same list (metrics.ts).
const AFTER_REPLY = ['tool_call_missing', 'output_invalid', 'run_store_failed', 'lease_lost']

/** Folds one event, observed at `now` in ms. */
export function spans(state: TraceState, event: AgentEvent, now: number): Step {
  // A model call that ended just before is ended first: with status ERROR and `error.type` when
  // the event is a `run.error` that is its own failure (the reply was incomplete, or its usage is
  // an estimate, which the core charges for a model call that failed before its `finish`, and the
  // error is not one the run raises after a complete reply).
  const { held, ...rest }: State = state
  if (held === undefined) return fold(state, event, now)
  const error = event.type === 'run.error' ? (event.error.code ?? event.error.name) : undefined
  const failed =
    error !== undefined &&
    (error === 'model_incomplete' || (held.estimated && !AFTER_REPLY.includes(error)))
  const attributes = { ...held.attributes, ...(failed && { [ERROR_TYPE]: error }) }
  const ended: SpanOp = { op: 'end', key: held.key, attributes, failed, at: held.at }
  const next = fold(rest, event, now)
  return { state: next.state, ops: [ended, ...next.ops] }
}

function fold(state: State, event: AgentEvent, now: number): Folded {
  const span = state.content === 'span'
  switch (event.type) {
    case 'run.started': {
      const model = event.model === undefined ? undefined : split(event.model)
      const shared = {
        [AGENT]: event.agent,
        ...(state.agentId !== undefined && { [AGENT_ID]: state.agentId }),
        ...(state.conversation !== undefined && { [CONVERSATION]: state.conversation }),
      }
      const given = state.input
      const input =
        span && given !== undefined && content(INPUT_MESSAGES, () => [userMessage(state, given)])
      // The caller's attributes first, so that lugos's own overwrite them.
      const attributes = {
        ...state.runAttributes,
        [OPERATION]: 'invoke_agent',
        ...shared,
        ...(model && { [MODEL]: model.name }),
        [RUN_ID]: event.runId,
        ...input,
      }
      const next = { ...state, shared, ...(model && { model }), open: [...state.open, 'agent'] }
      const op = started('agent', `invoke_agent ${event.agent}`, attributes, now)
      return { state: next, ops: [op] }
    }
    case 'step.started': {
      const key = `chat:${event.step}`
      const { model, prompt } = state
      const attributes = {
        [OPERATION]: 'chat',
        ...(model && { [PROVIDER]: model.provider, [MODEL]: model.name }),
        [STREAM]: true,
        ...(prompt && { [PROMPT_NAME]: prompt.name, [PROMPT_VERSION]: prompt.version }),
        ...state.shared,
        [STEP]: event.step,
      }
      const chat = { key, at: now, chunked: false }
      const op = started(key, model ? `chat ${model.name}` : 'chat', attributes, now)
      return { state: { ...state, chat, open: [...state.open, key] }, ops: [op] }
    }
    case 'text.delta':
    case 'object.delta': {
      const { chat } = state
      if (chat === undefined || chat.chunked) return { state, ops: [] }
      const attributes = { [FIRST_CHUNK]: Math.max(0, now - chat.at) / 1000 }
      const ops = [{ op: 'set', key: chat.key, attributes, at: now } as const]
      return { state: { ...state, chat: { ...chat, chunked: true } }, ops }
    }
    case 'usage': {
      const { usage } = event
      const { inputTokens, outputTokens, estimated } = usage
      const { chat, ...rest } = state
      const tokens = {
        input: state.tokens.input + inputTokens,
        output: state.tokens.output + outputTokens,
      }
      if (chat === undefined) return { state: { ...state, tokens }, ops: [] }
      const reported = estimated !== true && {
        [INPUT_TOKENS]: inputTokens,
        [OUTPUT_TOKENS]: outputTokens,
      }
      // Each detail only when present and non-zero, as the conventions recommend.
      const details = DETAILS.flatMap(([key, name]) => (usage[key] ? [[name, usage[key]]] : []))
      const attributes = { ...reported, ...Object.fromEntries(details) }
      const open = state.open.filter((each) => each !== chat.key)
      const held = { key: chat.key, attributes, at: now, estimated: estimated === true }
      return { state: { ...rest, tokens, open, held }, ops: [] }
    }
    case 'tool.call': {
      // The span starts at the call, once its result says whether the name may be recorded.
      const { callId, name, input } = event.call
      const attributes = {
        ...tool(state, name, callId),
        ...(span &&
          content(TOOL_ARGUMENTS, () => redacted(state, parsed(input), 'tool.arguments'))),
      }
      const pending = { ...state.pending, [`tool:${callId}`]: { name, attributes, at: now } }
      return { state: { ...state, pending }, ops: [] }
    }
    case 'tool.result': {
      // A resumed segment emits the result of a call whose `tool.call` an earlier segment had.
      const { callId, name, kind, output } = event.result
      const key = `tool:${callId}`
      const { [key]: called, ...pending } = state.pending ?? {}
      const resumed = { name, attributes: tool(state, name, callId, { [RESUMED]: true }), at: now }
      const { name: given, attributes: own, at } = called ?? resumed
      // A name the agent's tools refused is model output, not one of the tools.
      const refused = kind === 'error' && REFUSED.includes(codeOf(output))
      const other = { [TOOL_NAME]: OTHER_TOOL, ...(span && { [REQUESTED_NAME]: given }) }
      const named = refused ? { ...own, ...other } : own
      const start = started(key, refused ? 'execute_tool' : `execute_tool ${given}`, named, at)
      const attributes =
        kind === 'error'
          ? { [ERROR_TYPE]: codeOf(output) }
          : kind === 'denied'
            ? { [RESULT_KIND]: 'denied' }
            : { ...(span && content(TOOL_RESULT, () => redacted(state, output, 'tool.result'))) }
      const end: SpanOp = { op: 'end', key, attributes, failed: kind === 'error', at: now }
      return { state: { ...state, pending }, ops: [start, end] }
    }
    case 'interrupt': {
      // A tool call waiting for approval is marked, its span still waiting for its result.
      const marked = Object.entries(state.pending ?? {}).map(([key, call]) => {
        return [key, { ...call, attributes: { ...call.attributes, [INTERRUPTED]: true } }] as const
      })
      return { state: { ...state, pending: Object.fromEntries(marked) }, ops: [] }
    }
    case 'run.finished': {
      const { stopReason, output } = event
      const messages =
        span &&
        output !== undefined &&
        content(OUTPUT_MESSAGES, () => [text('assistant', redacted(state, output, 'assistant'))])
      return endAll(state, { [STOP_REASON]: stopReason, ...messages }, now)
    }
    case 'run.error':
      return endAll(state, {}, now, event.error.code ?? event.error.name)
    default:
      return { state, ops: [] }
  }
}

/** The start of the span `key`, at `at`: a time already past for a tool call's span. */
function started(key: string, name: string, attributes: Attributes, at: number): SpanOp {
  const kind = key.startsWith('chat:') ? 'client' : 'internal'
  return { op: 'start', key, name, kind, attributes, at }
}

/**
 * Ends every open span, the agent span last with the run's totals and `attributes`; a tool call
 * still waiting for its result has its span started first, under the name it was given.
 */
function endAll(from: State, attributes: Attributes, at: number, error?: string): Folded {
  const { pending = {}, chat: _ended, ...state } = from
  const waiting = Object.entries(pending)
  const starts = waiting.map(([key, call]) =>
    started(key, `execute_tool ${call.name}`, call.attributes, call.at),
  )
  const failure = error === undefined ? {} : { [ERROR_TYPE]: error }
  const totals = { [INPUT_TOKENS]: state.tokens.input, [OUTPUT_TOKENS]: state.tokens.output }
  const open = [...state.open, ...waiting.map(([key]) => key)]
  const ops = open.toReversed().map((key): SpanOp => {
    const own = key === 'agent' ? { ...totals, ...attributes } : {}
    return { op: 'end', key, attributes: { ...own, ...failure }, failed: error !== undefined, at }
  })
  return { state: { ...state, open: [] }, ops: [...starts, ...ops] }
}

/** `provider:model` splits on its first `:`; an id without one is both. */
export function split(id: string) {
  const at = id.indexOf(':')
  return at < 0 ? { provider: id, name: id } : { provider: id.slice(0, at), name: id.slice(at + 1) }
}

function tool(state: TraceState, name: string, callId: string, more?: Attributes): Attributes {
  const call = { [TOOL_NAME]: name, [TOOL_CALL_ID]: callId, [TOOL_TYPE]: 'function' }
  return { [OPERATION]: 'execute_tool', ...call, ...state.shared, ...more }
}

/** A message of the conventions' JSON schema with one text part; JSON output as its text. */
function text(role: 'user' | 'assistant', content: unknown) {
  return {
    role,
    parts: [
      { type: 'text', content: typeof content === 'string' ? content : JSON.stringify(content) },
    ],
  }
}

/**
 * The run's input as a message of the conventions. A media part is a `blob` without its content,
 * even for a URL, which may be signed: no payload or URL is recorded (ADR 0025 §7).
 */
function userMessage(state: TraceState, input: RunInput) {
  if (typeof input === 'string') return text('user', redacted(state, input, 'user'))
  const parts = input.map((part) =>
    part.type === 'text'
      ? { type: 'text', content: redacted(state, part.text, 'user') }
      : {
          type: 'blob',
          modality: part.type === 'image' ? 'image' : 'document',
          mime_type: part.mediaType,
        },
  )
  return { role: 'user', parts }
}

/** The caller's `redact` threw: the content it was given is not recorded. */
class Unredactable extends Error {}

/** The content attribute `key`, or none when `redact` threw (fail closed). */
function content(key: string, value: () => unknown): Attributes {
  try {
    return { [key]: value() }
  } catch (error) {
    if (error instanceof Unredactable) return {}
    throw error
  }
}

/**
 * `value` with each string leaf passed to the caller's `redact`, keys kept; as is without one.
 * An exception of `redact` becomes `Unredactable`, so that the attribute is left out and the run
 * goes on: the caller's redaction never breaks the run it observes.
 */
function redacted(state: TraceState, value: unknown, where: RedactWhere): unknown {
  const { redact } = state
  if (redact === undefined) return value
  const walk = (item: unknown): unknown => {
    if (typeof item === 'string') {
      try {
        return redact(item, where)
      } catch (error) {
        throw new Unredactable('redact threw', { cause: error })
      }
    }
    if (Array.isArray(item)) return item.map(walk)
    if (typeof item !== 'object' || item === null) return item
    return Object.fromEntries(Object.entries(item).map(([key, leaf]) => [key, walk(leaf)]))
  }
  return walk(value)
}

/** A tool's arguments as the value their JSON text holds, or the text when it does not parse. */
function parsed(input: string): unknown {
  try {
    return JSON.parse(input)
  } catch {
    return input
  }
}

/** The code of a tool error `{ code, message }`: only codes are recorded, never messages. */
export function codeOf(output: JsonValue): string {
  const code = typeof output === 'object' && output !== null && 'code' in output && output.code
  return typeof code === 'string' ? code : '_OTHER'
}

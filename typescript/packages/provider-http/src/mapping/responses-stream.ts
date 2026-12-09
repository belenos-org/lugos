// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Open Responses 2026-04-24 events folded into stream parts (ADR 0011, section 3). Text deltas
// come out as they arrive; function calls and the finish part at the end of the stream. Every
// event this fold does not name is ignored, and only a terminal event is required. A reasoning
// item with encrypted content, or with raw reasoning text when the model asks for it, becomes
// provider data when it is done (ADR 0012, section 3b and its amendment of 2 Dec).
import type { FinishReason, JsonValue, ModelStreamPart, ReportedUsage } from '@lugos/core'
import { errorFromEnvelope, isRecord, ProviderError } from './errors.ts'
import { fieldOf, reportedUsage } from './usage.ts'

type Call = {
  readonly index: number
  readonly callId: string
  readonly name: string
  readonly input: string
}

/** The end the terminal event gave: its finish reason, usage and output items. */
type Terminal = {
  readonly finishReason: FinishReason
  readonly usage?: ReportedUsage
  readonly output: readonly unknown[]
}

export type ResponsesState = {
  /** The `source` of the provider data this stream yields: `open-responses/<name>`. */
  readonly source: string
  readonly reasoningText: boolean
  readonly calls: readonly Call[]
  /** The `output_index` of the first message item, once one arrived. */
  readonly message?: number
  readonly terminal?: Terminal
}

export type ResponsesStep = {
  readonly state: ResponsesState
  readonly parts: readonly ModelStreamPart[]
}

/** The state before a stream's first event, for provider data from `source`. */
export const responsesState = (source: string, reasoningText = false): ResponsesState => ({
  source,
  reasoningText,
  calls: [],
})

/** A reasoning item as kept and sent back; raw `reasoning_text` only with `reasoningText`. */
export function reasoningItem(item: Readonly<Record<string, unknown>>, reasoningText: boolean) {
  const encrypted = text(item.encrypted_content)
  const raw = reasoningText && Array.isArray(item.content) ? item.content : []
  const content: JsonValue[] = raw.flatMap((part) =>
    isRecord(part) && part.type === 'reasoning_text' && typeof part.text === 'string'
      ? [{ type: 'reasoning_text', text: part.text }]
      : [],
  )
  if (encrypted === undefined && content.length === 0) return undefined
  return {
    type: 'reasoning',
    summary: (Array.isArray(item.summary) ? item.summary : []) as JsonValue[],
    ...(encrypted !== undefined && { encrypted_content: encrypted }),
    ...(content.length > 0 && { content }),
  }
}

const INCOMPLETE: ReadonlyMap<string, FinishReason['unified']> = new Map([
  ['max_output_tokens', 'length'],
  ['content_filter', 'content-filter'],
])

const count = (value: unknown) => (typeof value === 'number' ? value : undefined)
const text = (value: unknown) => (typeof value === 'string' ? value : undefined)

/** A `function_call` item as a call at `index`, or undefined for any other item. */
function callOf(index: number, item: unknown): Call | undefined {
  if (!isRecord(item) || item.type !== 'function_call') return undefined
  return {
    index,
    callId: text(item.call_id) ?? '',
    name: text(item.name) ?? '',
    input: text(item.arguments) ?? '',
  }
}

/**
 * The provider-data part of a done reasoning item worth keeping, with what came before it:
 * whether a message item did, and how many function calls. Undefined otherwise.
 */
function reasoningOf(state: ResponsesState, index: number, item: unknown) {
  if (!isRecord(item) || item.type !== 'reasoning') return undefined
  const kept = reasoningItem(item, state.reasoningText)
  if (kept === undefined) return undefined
  const data = {
    item: kept,
    text: state.message !== undefined && state.message < index,
    calls: state.calls.filter((call) => call.index < index).length,
  }
  return { type: 'provider-data', source: state.source, data } as const
}

/**
 * The calls with `call` in place of the one at its `output_index`, or added. An item without
 * `arguments` keeps the arguments its deltas built.
 */
function upsert(calls: readonly Call[], call: Call, item: unknown): readonly Call[] {
  const found = calls.find((other) => other.index === call.index)
  if (found === undefined) return [...calls, call]
  const kept =
    isRecord(item) && typeof item.arguments === 'string' ? call : { ...call, input: found.input }
  return calls.map((other) => (other === found ? kept : other))
}

/**
 * The usage of a terminal response. `cache_write_tokens` is outside the pinned 2026-04-24 schema
 * excerpt, but servers send it (live-m7), so it is read as the chat format reads it (lugos-29d).
 */
const usageOf = (value: unknown): ReportedUsage | undefined =>
  reportedUsage({
    inputTokens: fieldOf(value, 'input_tokens'),
    outputTokens: fieldOf(value, 'output_tokens'),
    cachedInputTokens: fieldOf(fieldOf(value, 'input_tokens_details'), 'cached_tokens'),
    cacheWriteInputTokens: fieldOf(fieldOf(value, 'input_tokens_details'), 'cache_write_tokens'),
    reasoningTokens: fieldOf(fieldOf(value, 'output_tokens_details'), 'reasoning_tokens'),
  })

function terminalOf(completed: boolean, response: Record<string, unknown>): Terminal {
  const details = isRecord(response.incomplete_details) ? response.incomplete_details : {}
  const reason = completed ? 'completed' : text(details.reason)
  const unified = completed ? 'stop' : (INCOMPLETE.get(reason ?? '') ?? 'other')
  const usage = usageOf(response.usage)
  const output = Array.isArray(response.output) ? response.output : []
  return {
    finishReason: reason === undefined ? { unified } : { unified, raw: reason },
    ...(usage === undefined ? {} : { usage }),
    output,
  }
}

/** Folds one SSE `data` field. `status` is the HTTP status of the response being read. */
export function readResponsesEvent(
  state: ResponsesState,
  data: string,
  status: number,
): ResponsesStep {
  if (data.trim() === '[DONE]') return { state, parts: [] }
  let event: unknown
  try {
    event = JSON.parse(data)
  } catch (cause) {
    const error = new ProviderError({ status, message: 'Invalid JSON in the event stream', cause })
    return { state, parts: [{ type: 'error', error }] }
  }
  if (!isRecord(event)) return { state, parts: [] }
  const response = isRecord(event.response) ? event.response : {}
  const index = count(event.output_index) ?? -1
  switch (event.type) {
    case 'response.output_text.delta': {
      const delta = text(event.delta)
      return { state, parts: delta ? [{ type: 'text-delta', delta }] : [] }
    }
    case 'response.output_item.added':
    case 'response.output_item.done': {
      const call = callOf(index, event.item)
      const calls = call ? upsert(state.calls, call, event.item) : state.calls
      const first =
        isRecord(event.item) && event.item.type === 'message' && state.message === undefined
      const reasoning =
        event.type === 'response.output_item.done'
          ? reasoningOf(state, index, event.item)
          : undefined
      return {
        state: { ...state, calls, ...(first && { message: index }) },
        parts: reasoning === undefined ? [] : [reasoning],
      }
    }
    case 'response.function_call_arguments.delta': {
      // Matched by `output_index`, which every delta carries: item ids may be empty.
      const calls = state.calls.map((call) =>
        call.index === index ? { ...call, input: call.input + (text(event.delta) ?? '') } : call,
      )
      return { state: { ...state, calls }, parts: [] }
    }
    case 'response.completed':
    case 'response.incomplete':
      return {
        state: { ...state, terminal: terminalOf(event.type === 'response.completed', response) },
        parts: [],
      }
    case 'error':
    case 'response.failed': {
      const error =
        errorFromEnvelope(status, event.type === 'error' ? event : { error: response.error }) ??
        new ProviderError({ status, message: 'The response failed' })
      return { state, parts: [{ type: 'error', error }] }
    }
    default:
      return { state, parts: [] }
  }
}

/** Whether the terminal event arrived: what follows it is not read. */
export const responsesFinished = (state: ResponsesState): boolean => state.terminal !== undefined

/**
 * The parts that close the stream: each streamed function call in `output_index` order, then
 * the terminal output's calls that no streamed item carried, then `finish`. Without a terminal
 * event, the finish reason is `interrupted`; after `response.completed`, it is `tool-calls`
 * when any tool-call part was emitted.
 */
export function endOfResponses(state: ResponsesState): readonly ModelStreamPart[] {
  const { terminal } = state
  const streamed = [...state.calls].sort((a, b) => a.index - b.index)
  const known = new Set(streamed.map((call) => call.callId))
  const late = (terminal?.output ?? []).flatMap((item, index) => {
    const call = callOf(index, item)
    return call && !known.has(call.callId) ? [call] : []
  })
  const calls = [...streamed, ...late]
  const toolCalls = calls.map(
    (call): ModelStreamPart => ({
      type: 'tool-call',
      callId: call.callId,
      name: call.name,
      input: call.input,
    }),
  )
  if (terminal === undefined) {
    return [...toolCalls, { type: 'finish', finishReason: { unified: 'interrupted' } }]
  }
  const finishReason: FinishReason =
    terminal.finishReason.unified === 'stop' && calls.length > 0
      ? { ...terminal.finishReason, unified: 'tool-calls' }
      : terminal.finishReason
  return [
    ...toolCalls,
    terminal.usage === undefined
      ? { type: 'finish', finishReason }
      : { type: 'finish', finishReason, usage: terminal.usage },
  ]
}

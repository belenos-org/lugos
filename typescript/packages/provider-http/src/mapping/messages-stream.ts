// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Messages API events folded into stream parts (ADR 0012, section 3). Text deltas come out as
// they arrive; a tool call and a thinking block (as provider data, with what came before it) at
// their block's stop; `finish` at the end. Events this fold does not name are ignored.
import type { FinishReason, JsonValue, ModelStreamPart, ReportedUsage } from '@lugos/core'
import { errorFromEnvelope, isRecord, ProviderError } from './errors.ts'
import { fieldOf, reportedUsage } from './usage.ts'

type Block =
  | { readonly kind: 'tool'; readonly id: string; readonly name: string; readonly json: string }
  | { readonly kind: 'thinking'; readonly item: Readonly<Record<string, JsonValue>> }

export type MessagesState = {
  /** The `source` of the provider data this stream yields: `messages/<name>`. */
  readonly source: string
  /** The open tool and thinking blocks, by index. */
  readonly blocks: Readonly<Record<number, Block>>
  /** Whether text came out, and how many tool calls: where a thinking block stands. */
  readonly text: boolean
  readonly calls: number
  readonly usage?: ReportedUsage
  readonly stopReason?: string
  /** Whether `message_stop` arrived: what follows it is not read. */
  readonly done: boolean
}

export type MessagesStep = {
  readonly state: MessagesState
  readonly parts: readonly ModelStreamPart[]
}

/** The state before a stream's first event, for provider data from `source`. */
export const messagesState = (source: string): MessagesState => ({
  source,
  blocks: {},
  text: false,
  calls: 0,
  done: false,
})

const FINISH: ReadonlyMap<string, FinishReason['unified']> = new Map([
  ['end_turn', 'stop'],
  ['stop_sequence', 'stop'],
  ['tool_use', 'tool-calls'],
  ['max_tokens', 'length'],
  ['model_context_window_exceeded', 'length'],
  ['refusal', 'content-filter'],
  // The reply is unfinished: the core takes it as incomplete, never as the answer.
  ['pause_turn', 'interrupted'],
])

const count = (value: unknown) => (typeof value === 'number' ? value : 0)
const text = (value: unknown) => (typeof value === 'string' ? value : '')

/** The block a `content_block_start` opens, or undefined for a text or an unknown block. */
function blockOf(value: unknown): Block | undefined {
  if (!isRecord(value)) return undefined
  if (value.type === 'tool_use') {
    return { kind: 'tool', id: text(value.id), name: text(value.name), json: '' }
  }
  if (value.type === 'thinking' || value.type === 'redacted_thinking') {
    return { kind: 'thinking', item: value as Record<string, JsonValue> }
  }
  return undefined
}

/** `block` with one delta applied: tool input, thinking text or signature; others ignored. */
function applied(block: Block, delta: Readonly<Record<string, unknown>>): Block {
  if (block.kind === 'tool') {
    return delta.type === 'input_json_delta'
      ? { ...block, json: block.json + text(delta.partial_json) }
      : block
  }
  const field =
    delta.type === 'thinking_delta'
      ? 'thinking'
      : delta.type === 'signature_delta'
        ? 'signature'
        : ''
  if (field === '') return block
  return {
    kind: 'thinking',
    item: { ...block.item, [field]: text(block.item[field]) + text(delta[field]) },
  }
}

/** `state` without the block at `index`. */
function closed(state: MessagesState, index: number): MessagesState {
  const { [index]: _, ...blocks } = state.blocks
  return { ...state, blocks }
}

/** The parts a block's stop gives: a tool call, or a thinking block as provider data. */
function stopped(state: MessagesState, index: number): MessagesStep {
  const block = state.blocks[index]
  const rest = closed(state, index)
  if (block?.kind === 'tool') {
    const input = block.json === '' ? '{}' : block.json
    const part = { type: 'tool-call', callId: block.id, name: block.name, input } as const
    return { state: { ...rest, calls: rest.calls + 1 }, parts: [part] }
  }
  if (block?.kind === 'thinking') {
    const data = { item: block.item, text: state.text, calls: state.calls }
    return { state: rest, parts: [{ type: 'provider-data', source: state.source, data }] }
  }
  return { state: rest, parts: [] }
}

/** Folds one SSE `data` field. `status` is the HTTP status of the response being read. */
export function readMessagesEvent(
  state: MessagesState,
  data: string,
  status: number,
): MessagesStep {
  let event: unknown
  try {
    event = JSON.parse(data)
  } catch (cause) {
    const error = new ProviderError({ status, message: 'Invalid JSON in the event stream', cause })
    return { state, parts: [{ type: 'error', error }] }
  }
  if (!isRecord(event)) return { state, parts: [] }
  const index = typeof event.index === 'number' ? event.index : -1
  switch (event.type) {
    case 'message_start': {
      const usage = isRecord(event.message) ? event.message.usage : undefined
      if (!isRecord(usage)) return { state, parts: [] }
      // Every input token read counts, from the cache or not; the cache counts are its subsets.
      const inputTokens =
        count(usage.input_tokens) +
        count(usage.cache_creation_input_tokens) +
        count(usage.cache_read_input_tokens)
      const next = reportedUsage({
        inputTokens,
        cachedInputTokens: usage.cache_read_input_tokens,
        cacheWriteInputTokens: usage.cache_creation_input_tokens,
      })
      return { state: { ...state, ...(next && { usage: next }) }, parts: [] }
    }
    case 'content_block_start': {
      const block = blockOf(event.content_block)
      const blocks = block === undefined ? state.blocks : { ...state.blocks, [index]: block }
      return { state: { ...state, blocks }, parts: [] }
    }
    case 'content_block_delta': {
      const delta = isRecord(event.delta) ? event.delta : {}
      if (delta.type === 'text_delta') {
        const piece = text(delta.text)
        return piece === ''
          ? { state, parts: [] }
          : { state: { ...state, text: true }, parts: [{ type: 'text-delta', delta: piece }] }
      }
      const block = state.blocks[index]
      if (block === undefined) return { state, parts: [] }
      return {
        state: { ...state, blocks: { ...state.blocks, [index]: applied(block, delta) } },
        parts: [],
      }
    }
    case 'content_block_stop':
      return stopped(state, index)
    case 'message_delta': {
      const delta = isRecord(event.delta) ? event.delta : {}
      const output = fieldOf(event.usage, 'output_tokens')
      const stopReason =
        typeof delta.stop_reason === 'string' ? delta.stop_reason : state.stopReason
      const usage =
        typeof output === 'number'
          ? reportedUsage({
              ...state.usage,
              inputTokens: state.usage?.inputTokens ?? 0,
              outputTokens: output,
              reasoningTokens: fieldOf(
                fieldOf(event.usage, 'output_tokens_details'),
                'thinking_tokens',
              ),
            })
          : state.usage
      return {
        state: {
          ...state,
          ...(stopReason === undefined ? {} : { stopReason }),
          ...(usage === undefined ? {} : { usage }),
        },
        parts: [],
      }
    }
    case 'message_stop':
      return { state: { ...state, done: true }, parts: [] }
    case 'error': {
      const error =
        errorFromEnvelope(status, event) ??
        new ProviderError({ status, message: 'The stream failed' })
      return { state, parts: [{ type: 'error', error }] }
    }
    default:
      return { state, parts: [] }
  }
}

/** Whether `message_stop` arrived. */
export const messagesFinished = (state: MessagesState): boolean => state.done

/**
 * The part that closes the stream: `finish`, with the stop reason mapped and kept as `raw`, and
 * the usage reported. Without `message_stop` the finish reason is `interrupted`.
 */
export function endOfMessages(state: MessagesState): readonly ModelStreamPart[] {
  const raw = state.stopReason
  const finishReason: FinishReason = !state.done
    ? { unified: 'interrupted' }
    : raw === undefined
      ? { unified: 'other' }
      : { unified: FINISH.get(raw) ?? 'other', raw }
  const usage: ReportedUsage | undefined = state.usage
  return [
    usage === undefined
      ? { type: 'finish', finishReason }
      : { type: 'finish', finishReason, usage },
  ]
}

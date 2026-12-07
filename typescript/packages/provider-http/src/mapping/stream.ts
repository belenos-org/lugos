// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Server-sent chat-completion chunks folded into stream parts. Text deltas come out as they
// arrive; tool calls, assembled by index (or by id when a server sends no index), and the finish part come out at the end of the stream.
import type { FinishReason, ModelStreamPart, ReportedUsage } from '@lugos/core'
import { errorFromEnvelope, isRecord, ProviderError } from './errors.ts'
import { fieldOf, reportedUsage } from './usage.ts'

type PendingCall = {
  readonly index: number
  readonly id: string
  readonly name: string
  readonly input: string
}

export type ChunkState = {
  readonly calls: readonly PendingCall[]
  readonly finishReason?: string
  readonly usage?: ReportedUsage
  /** Whether `[DONE]` arrived. */
  readonly done: boolean
}

export type ChunkStep = { readonly state: ChunkState; readonly parts: readonly ModelStreamPart[] }

export const initialChunkState: ChunkState = { calls: [], done: false }

const UNIFIED: ReadonlyMap<string, FinishReason['unified']> = new Map([
  ['stop', 'stop'],
  ['length', 'length'],
  ['content_filter', 'content-filter'],
  ['tool_calls', 'tool-calls'],
  ['function_call', 'tool-calls'],
  ['error', 'error'],
])

const count = (value: unknown) => (typeof value === 'number' ? value : undefined)
const text = (value: unknown) => (typeof value === 'string' ? value : undefined)

const usageOf = (value: unknown): ReportedUsage | undefined =>
  reportedUsage({
    inputTokens: fieldOf(value, 'prompt_tokens'),
    outputTokens: fieldOf(value, 'completion_tokens'),
    cachedInputTokens: fieldOf(fieldOf(value, 'prompt_tokens_details'), 'cached_tokens'),
    cacheWriteInputTokens: fieldOf(fieldOf(value, 'prompt_tokens_details'), 'cache_write_tokens'),
    reasoningTokens: fieldOf(fieldOf(value, 'completion_tokens_details'), 'reasoning_tokens'),
  })

/**
 * The pending call a fragment continues, if any. With an `index`, the call of that index.
 * Without one, as some servers send: a new `id` starts a new call, and a fragment with neither
 * continues the call started last.
 */
function continued(calls: readonly PendingCall[], index: number | undefined, id: string) {
  if (index !== undefined) return calls.find((call) => call.index === index)
  const last = calls.at(-1)
  return id === '' || id === last?.id ? last : undefined
}

function mergeCall(calls: readonly PendingCall[], fragment: unknown): readonly PendingCall[] {
  if (!isRecord(fragment)) return calls
  const id = text(fragment.id) ?? ''
  const fn = isRecord(fragment.function) ? fragment.function : {}
  const found = continued(calls, count(fragment.index), id)
  const call = {
    index:
      found?.index ??
      count(fragment.index) ??
      Math.max(-1, ...calls.map((other) => other.index)) + 1,
    id: found?.id || id,
    name: found?.name || (text(fn.name) ?? ''),
    input: (found?.input ?? '') + (text(fn.arguments) ?? ''),
  }
  return found === undefined
    ? [...calls, call]
    : calls.map((other) => (other === found ? call : other))
}

/** Folds one SSE `data` field. `status` is the HTTP status of the response being read. */
export function readEvent(state: ChunkState, data: string, status: number): ChunkStep {
  if (data.trim() === '[DONE]') return { state: { ...state, done: true }, parts: [] }
  let value: unknown
  try {
    value = JSON.parse(data)
  } catch (cause) {
    const error = new ProviderError({ status, message: 'Invalid JSON in the event stream', cause })
    return { state, parts: [{ type: 'error', error }] }
  }
  const failure = errorFromEnvelope(status, value)
  if (failure !== undefined) return { state, parts: [{ type: 'error', error: failure }] }
  if (!isRecord(value)) return { state, parts: [] }

  const parts: ModelStreamPart[] = []
  let next: ChunkState = { ...state }
  const usage = usageOf(value.usage)
  if (usage !== undefined) next = { ...next, usage }
  const choices: readonly unknown[] = Array.isArray(value.choices) ? value.choices : []
  for (const choice of choices) {
    if (!isRecord(choice) || (choice.index !== undefined && choice.index !== 0)) continue
    const delta = isRecord(choice.delta) ? choice.delta : {}
    const content = text(delta.content)
    if (content) parts.push({ type: 'text-delta', delta: content })
    const fragments: readonly unknown[] = Array.isArray(delta.tool_calls) ? delta.tool_calls : []
    next = { ...next, calls: fragments.reduce(mergeCall, next.calls) }
    const finishReason = text(choice.finish_reason)
    if (finishReason !== undefined) next = { ...next, finishReason }
  }
  return { state: next, parts }
}

/**
 * The parts that close the stream: each tool call in index order, passed through as sent, then
 * `finish`. Without a finish reason, the reason is `other` after `[DONE]`, `interrupted` without.
 */
export function endOfStream(state: ChunkState): readonly ModelStreamPart[] {
  const calls = [...state.calls].sort((a, b) => a.index - b.index)
  const raw = state.finishReason
  const finishReason: FinishReason =
    raw !== undefined
      ? { unified: UNIFIED.get(raw) ?? 'other', raw }
      : { unified: state.done ? 'other' : 'interrupted' }
  return [
    ...calls.map(
      (call): ModelStreamPart => ({
        type: 'tool-call',
        callId: call.id,
        name: call.name,
        input: call.input,
      }),
    ),
    state.usage === undefined
      ? { type: 'finish', finishReason }
      : { type: 'finish', finishReason, usage: state.usage },
  ]
}

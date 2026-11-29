// SPDX-License-Identifier: CECILL-C
// Server-sent chat-completion chunks folded into stream parts. Text deltas come out as they
// arrive; tool calls, assembled by index, and the finish part come out at the end of the stream.
import type { FinishReason, ModelStreamPart, ReportedUsage } from '@lugos/core'
import { errorFromEnvelope, isRecord, ProviderError } from './errors.ts'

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

function usageOf(value: unknown): ReportedUsage | undefined {
  if (!isRecord(value)) return undefined
  const inputTokens = count(value.prompt_tokens)
  const outputTokens = count(value.completion_tokens)
  if (inputTokens === undefined && outputTokens === undefined) return undefined
  return {
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
  }
}

function mergeCall(calls: readonly PendingCall[], fragment: unknown): readonly PendingCall[] {
  if (!isRecord(fragment)) return calls
  const index = count(fragment.index) ?? 0
  const fn = isRecord(fragment.function) ? fragment.function : {}
  const found = calls.find((call) => call.index === index)
  const call = {
    index,
    id: found?.id || (text(fragment.id) ?? ''),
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

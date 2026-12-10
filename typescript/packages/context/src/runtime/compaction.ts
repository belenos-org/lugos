// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Compaction (ADR 0016, section 7): once the caller's trigger holds, the head of the planned
// messages, cut by whole chunks of steps, is replaced by the caller's summary in a user message.
// The summary is memoised by the head, so the request prefix stays stable between two cuts.
import {
  LugosConfigError,
  MEDIA_TOKENS,
  type Message,
  type Middleware,
  type PrepareContext,
  type PreparedRequest,
  type ReportedUsage,
  requestByteLength,
  type Usage,
} from '@lugos/core'
import { cut } from '../domain/cut.ts'
import { sha256 } from './hash.ts'

/** The caller's store of summaries, by key: a `Map` fits. Its lifetime and scope are the caller's. */
export type CompactionMemo = {
  get(key: string): string | undefined | Promise<string | undefined>
  set(key: string, text: string): unknown
}

/**
 * `trigger` sees the planned messages, their size with the tools as JSON bytes (an upper bound on
 * tokens for text) and the run's usage so far; as in the core's input bound, each image or file
 * part counts `mediaTokens` (default `MEDIA_TOKENS`) instead of its base64 `data`, an estimate,
 * while a URL part's own bytes still count: give it the budget's `mediaTokens`. `summarize` writes
 * the summary of the head, given the hook context of that step (its run id, context and signal);
 * the head keeps its media parts, which survive only through that text. Its `usage`, if any, goes
 * to `onUsage`, never to the run's budget. The last `keepSteps` steps are kept verbatim and the
 * cut moves by `chunkSteps` steps, both integers ≥ 1. `namespace` tells apart two compactions
 * that share one `memo`. The memo key holds neither the run nor its context: a summarizer whose
 * behaviour depends on them needs one memo, or one `namespace`, per tenant.
 */
export type CompactionOptions<Context = unknown> = {
  readonly trigger: (view: {
    readonly messages: readonly Message[]
    readonly requestBytes: number
    readonly usage: Usage
  }) => boolean
  readonly summarize: (
    head: readonly Message[],
    ctx: PrepareContext<Context>,
  ) => Promise<{ readonly text: string; readonly usage?: ReportedUsage }>
  readonly keepSteps: number
  readonly chunkSteps: number
  readonly memo: CompactionMemo
  readonly namespace?: string
  readonly onUsage?: (usage: ReportedUsage, ctx: PrepareContext<Context>) => void
  readonly mediaTokens?: number
}

const bytes = new TextEncoder()
/** The two fields of a model request that a prepared request lacks; their bytes are taken out. */
const FILLER = { toolChoice: 'none', responseFormat: { type: 'text' } } as const

/** `requestByteLength` of a prepared request: its JSON bytes, media counted as `mediaTokens`. */
function requestBytesOf(request: PreparedRequest, mediaTokens: number): number {
  const full = { ...request, ...FILLER }
  const rest = bytes.encode(JSON.stringify({ ...request, messages: [] })).length
  return (
    requestByteLength(full, { mediaTokens }) - requestByteLength({ ...full, messages: [] }) + rest
  )
}
const isCount = (value: number) => Number.isInteger(value) && value >= 1

/** A middleware whose `prepareModel` replaces the head of long transcripts with a summary. */
export function compaction<Context = unknown>(
  options: CompactionOptions<Context>,
): Middleware<Context> {
  const { trigger, summarize, keepSteps, chunkSteps, memo, namespace, onUsage } = options
  const { mediaTokens = MEDIA_TOKENS } = options
  if (!isCount(keepSteps) || !isCount(chunkSteps)) {
    throw new LugosConfigError('compaction: keepSteps and chunkSteps must be integers ≥ 1')
  }
  if (memo === undefined || trigger === undefined || summarize === undefined) {
    throw new LugosConfigError('compaction: trigger, summarize and memo are required')
  }
  return {
    async prepareModel(ctx, request) {
      const view = {
        messages: request.messages,
        requestBytes: requestBytesOf(request, mediaTokens),
      }
      const parts = trigger({ ...view, usage: ctx.usage })
        ? cut(request.messages, keepSteps, chunkSteps)
        : undefined
      if (parts === undefined) return request
      const key = await sha256(JSON.stringify([namespace ?? null, parts.head]))
      let text = await memo.get(key)
      if (text === undefined) {
        const summary = await summarize(parts.head, ctx)
        text = summary.text
        await memo.set(key, text)
        if (summary.usage !== undefined) onUsage?.(summary.usage, ctx)
      }
      const summaryMessage: Message = { role: 'user', content: [{ type: 'text', text }] }
      return { ...request, messages: [...parts.system, summaryMessage, ...parts.tail] }
    },
  }
}

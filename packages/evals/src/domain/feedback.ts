// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Feedback records (ADR 0014, section 6): one JSON-safe record per scorer of a run, for a store or
// an OpenTelemetry evaluation event. lugos holds no trace, span or response id: the caller links them.
import type { Clock } from '@lugos/core'
import { byName } from './report.ts'
import type { NotScoredCode, ScoreResult } from './score.ts'

/** The caller's ids that tie a record to the scored run's trace, span or model response. */
export type FeedbackLink = {
  readonly traceId?: string
  readonly spanId?: string
  readonly responseId?: string
}

/**
 * One scorer's result for one run: `value` when scored, else `error` (a not-scored code) and
 * `reason`. `at` comes from the caller's clock.
 */
export type Feedback = FeedbackLink & {
  readonly runId: string
  readonly name: string
  readonly at: number
  readonly value?: number
  readonly label?: string
  readonly explanation?: string
  readonly error?: NotScoredCode
  readonly reason?: string
}

/** One record per scorer, sorted by name; a result without a code reads as `not_applicable`. */
export function feedbackFrom(source: {
  readonly runId: string
  readonly scores: { readonly [scorer: string]: ScoreResult }
  readonly clock: Clock
  readonly link?: FeedbackLink
}): Feedback[] {
  const { clock, link } = source
  const at = clock.now()
  return byName(source.scores).map(([name, result]): Feedback => {
    const { label, explanation } = result
    const outcome =
      'score' in result
        ? { value: result.score }
        : { error: result.code ?? 'not_applicable', reason: result.notScored }
    return {
      runId: source.runId,
      name,
      at,
      ...outcome,
      ...(label !== undefined && { label }),
      ...(explanation !== undefined && { explanation }),
      ...(link?.traceId !== undefined && { traceId: link.traceId }),
      ...(link?.spanId !== undefined && { spanId: link.spanId }),
      ...(link?.responseId !== undefined && { responseId: link.responseId }),
    }
  })
}

/** Writes records as JSONL, one per line; the caller writes the file. */
export function formatFeedback(records: readonly Feedback[]): string {
  return records.map((record) => `${JSON.stringify(record)}\n`).join('')
}

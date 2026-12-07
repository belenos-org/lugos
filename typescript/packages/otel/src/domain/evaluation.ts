// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The evaluation event of semantic-conventions-genai v0.1.0 (ADR 0014, section 6), built from a
// feedback record: a structural type, so this package does not import evals. Content (the judge's
// explanation) is recorded only on request, and the free-text reason never.
import type { Redact } from './spans.ts'

/** The fields of a feedback record that the evaluation event reads. */
export type Evaluation = {
  readonly name: string
  readonly value?: number
  readonly label?: string
  readonly explanation?: string
  readonly error?: string
  readonly responseId?: string
}

/** A log-based event: the caller emits it through its own Logs API. */
export type EvaluationEvent = {
  readonly name: 'gen_ai.evaluation.result'
  readonly attributes: { readonly [attribute: string]: string | number }
}

const CODES: readonly string[] = [
  'not_applicable',
  'output_invalid',
  'judge_failed',
  'scorer_failed',
]

/**
 * The `gen_ai.evaluation.result` event of `record`. `error.type` is one of the four not-scored
 * codes, any other value `_OTHER`. With `content: 'event'` the explanation is recorded too, as
 * `redact(explanation, 'assistant')` when `redact` is given (ADR 0020, section 6).
 */
export function evaluationEvent(
  record: Evaluation,
  options: { readonly content?: 'none' | 'event'; readonly redact?: Redact } = {},
): EvaluationEvent {
  const { name, value, label, explanation, error, responseId } = record
  const recordContent = options.content === 'event' && explanation !== undefined
  return {
    name: 'gen_ai.evaluation.result',
    attributes: {
      'gen_ai.evaluation.name': name,
      ...(value !== undefined && { 'gen_ai.evaluation.score.value': value }),
      ...(label !== undefined && { 'gen_ai.evaluation.score.label': label }),
      ...(recordContent && {
        'gen_ai.evaluation.explanation':
          options.redact === undefined ? explanation : options.redact(explanation, 'assistant'),
      }),
      ...(responseId !== undefined && { 'gen_ai.response.id': responseId }),
      ...(error !== undefined && { 'error.type': CODES.includes(error) ? error : '_OTHER' }),
    },
  }
}

// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-EVL11: feedback records (ADR 0014, section 6), through the package's entry point.
import { fixedClock } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { type Feedback, feedbackFrom, formatFeedback, type ScoreResult } from '../../src/index.ts'

describe('FR-EVL11', () => {
  it('FR-EVL11: given scores scored, not scored with a code, not scored without one and labelled, a run id, a fixed clock and a link, when feedbackFrom then formatFeedback run, then there is one JSON-safe record per scorer, at from the clock, the link ids filled, and a not-scored result gives error and reason, never value 0', () => {
    const scores: Record<string, ScoreResult> = {
      judge: {
        score: 1,
        label: 'correct',
        explanation: 'Same delay.',
        usage: { inputTokens: 80, outputTokens: 12 },
      },
      trajectoryMatch: { notScored: 'case q has no expected trajectory', code: 'not_applicable' },
      abstained: { notScored: 'unlabelled' },
      exactMatch: { score: 0 },
    }
    const link = {
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      spanId: '00f067aa0ba902b7',
      responseId: 'resp-1',
    }

    const records = feedbackFrom({
      runId: 'run-7',
      scores,
      clock: fixedClock(1_700_000_000_000),
      link,
    })

    expect(records).toStrictEqual<Feedback[]>([
      {
        runId: 'run-7',
        name: 'abstained',
        at: 1_700_000_000_000,
        error: 'not_applicable',
        reason: 'unlabelled',
        ...link,
      },
      { runId: 'run-7', name: 'exactMatch', at: 1_700_000_000_000, value: 0, ...link },
      {
        runId: 'run-7',
        name: 'judge',
        at: 1_700_000_000_000,
        value: 1,
        label: 'correct',
        explanation: 'Same delay.',
        ...link,
      },
      {
        runId: 'run-7',
        name: 'trajectoryMatch',
        at: 1_700_000_000_000,
        error: 'not_applicable',
        reason: 'case q has no expected trajectory',
        ...link,
      },
    ])
    expect(JSON.parse(JSON.stringify(records))).toStrictEqual(records)
    const jsonl = formatFeedback(records)
    expect(jsonl.split('\n')).toHaveLength(5)
    expect(jsonl.endsWith('\n')).toBe(true)
    expect(
      jsonl
        .split('\n')
        .slice(0, 4)
        .map((line) => JSON.parse(line)),
    ).toStrictEqual(records)
    expect(
      feedbackFrom({ runId: 'run-8', scores: { exactMatch: { score: 1 } }, clock: fixedClock(5) }),
    ).toStrictEqual([{ runId: 'run-8', name: 'exactMatch', at: 5, value: 1 }])
    // A link carrying more than its three ids cannot overwrite the record (judge finding 5).
    const loose = { responseId: 'resp-9', runId: 'forged', value: 0 }
    expect(
      feedbackFrom({
        runId: 'run-9',
        scores: { exactMatch: { score: 1 } },
        clock: fixedClock(5),
        link: loose,
      }),
    ).toStrictEqual([{ runId: 'run-9', name: 'exactMatch', at: 5, value: 1, responseId: 'resp-9' }])
  })
})

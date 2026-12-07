// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: keep the scores of production runs as feedback records, linked to the run's trace, in a
// JSONL file the application writes.
import { type Feedback, type FeedbackLink, feedbackFrom, formatFeedback } from '@lugos/evals'
import { fixedClock } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

describe('keep scores as feedback records', () => {
  it('given the scores of a run and the ids of its trace, when feedbackFrom and formatFeedback run, then each scorer gives one record with the time and the link, and a not-scored result keeps its code and reason', () => {
    // The trace and span ids are the application's: lugos holds none.
    const link: FeedbackLink = {
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      spanId: '00f067aa0ba902b7',
    }

    const records: Feedback[] = feedbackFrom({
      runId: 'run-7',
      scores: {
        exactMatch: { score: 1 },
        judge: { notScored: 'the judge failed: model_failed', code: 'judge_failed' },
      },
      clock: fixedClock(Date.UTC(2026, 11, 3)),
      link,
    })

    expect(records).toEqual([
      { runId: 'run-7', name: 'exactMatch', at: Date.UTC(2026, 11, 3), value: 1, ...link },
      {
        runId: 'run-7',
        name: 'judge',
        at: Date.UTC(2026, 11, 3),
        error: 'judge_failed',
        reason: 'the judge failed: model_failed',
        ...link,
      },
    ])
    // One JSON object per line: append it to the application's feedback file.
    expect(formatFeedback(records)).toBe(
      `${records.map((each) => JSON.stringify(each)).join('\n')}\n`,
    )
  })
})

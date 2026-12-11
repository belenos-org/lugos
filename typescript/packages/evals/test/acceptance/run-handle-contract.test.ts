// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The scored agent keeps the RunHandle protocol of every agent (ADR 0028): the shared contract of
// @lugos/testing, run against scoredAgent with a scorer, every run sampled; run_consumed included.
import { fixedClock } from '@lugos/testing'
import { runHandleContract } from '@lugos/testing/contracts'
import { describe, it } from 'vitest'
import { defineScorer, scoredAgent } from '../../src/index.ts'

describe('the scored agent keeps the run-handle contract', () => {
  const answered = defineScorer({
    name: 'answered',
    score: ({ result }) => ({ score: result.output === undefined ? 0 : 1 }),
  })
  const contract = runHandleContract((agent) =>
    scoredAgent(agent, {
      scorers: [answered],
      sample: () => true,
      sink: () => {},
      clock: fixedClock(0),
    }),
  )
  for (const { name, run } of contract) it(name, run)
})

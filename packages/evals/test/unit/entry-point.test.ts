// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The package resolves through its published entry point and exports exactly its public API.
import { describe, expect, it } from 'vitest'

describe('@lugos/evals entry point', () => {
  it('exports the scorers, defineScorer, runGoldenSet and the report helpers', async () => {
    const entry = await import('@lugos/evals')
    expect(Object.keys(entry).sort()).toEqual([
      'abstainedCorrectly',
      'checkThresholds',
      'citationsInContext',
      'defineScorer',
      'formatReport',
      'noForbiddenSource',
      'readCases',
      'runGoldenSet',
      'schemaValid',
    ])
  })
})

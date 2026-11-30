// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The package resolves through its published entry point and exports exactly its public API.
import { describe, expect, it } from 'vitest'

describe('@lugos/evals entry point', () => {
  it('exports the scorers, defineScorer and runGoldenSet', async () => {
    const entry = await import('@lugos/evals')
    expect(Object.keys(entry).sort()).toEqual([
      'abstainedCorrectly',
      'citationsInContext',
      'defineScorer',
      'noForbiddenSource',
      'runGoldenSet',
      'schemaValid',
    ])
  })
})

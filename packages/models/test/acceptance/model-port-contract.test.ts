// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-RES12 (plan.md, M12; ADR 0015, section 7): each combinator passes modelPortContract, with its
// ports built around fakeModel([scenario.reply]). cachedModel and rateLimited join in T6.

import { fakeModel } from '@lugos/testing'
import { modelPortContract } from '@lugos/testing/contracts'
import { describe, expect, it } from 'vitest'
import { fallbackModel, routedModel } from '../../src/index.ts'

describe('FR-RES12: modelPortContract on the combinators', () => {
  it('FR-RES12: given fallbackModel whose first port fails with a retryable error part, and routedModel, each around fakeModel([scenario.reply]), when modelPortContract runs, then every case passes for each', async () => {
    const failures: string[] = []
    const ports = {
      fallbackModel: modelPortContract((scenario) =>
        fallbackModel([
          fakeModel([[{ type: 'error', error: { retryable: true }, requestSent: true }]], {
            id: 'primary:model',
          }),
          fakeModel([scenario.reply], { id: 'secondary:model' }),
        ]),
      ),
      routedModel: modelPortContract((scenario) => {
        const inner = fakeModel([scenario.reply])
        return routedModel(() => inner, { id: 'router:default' })
      }),
    }
    for (const [combinator, cases] of Object.entries(ports)) {
      for (const { name, run } of cases) {
        await run().catch((error: unknown) => failures.push(`${combinator}: ${name}: ${error}`))
      }
    }
    expect(failures).toEqual([])
  })
})

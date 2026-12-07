// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-RES12 (plan.md, M12; ADR 0015, section 7): each combinator passes modelPortContract, with its
// ports built around fakeModel([scenario.reply]).

import type { ModelStreamPart } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { modelPortContract } from '@lugos/testing/contracts'
import { describe, expect, it } from 'vitest'
import {
  cachedModel,
  fallbackModel,
  type ModelCache,
  rateLimited,
  routedModel,
} from '../../src/index.ts'

function memoryCache(): ModelCache {
  const entries = new Map<string, readonly ModelStreamPart[]>()
  return {
    get: async (key) => entries.get(key),
    set: async (key, parts) => {
      entries.set(key, parts)
    },
  }
}

describe('FR-RES12: modelPortContract on the combinators', () => {
  it('FR-RES12: given fallbackModel whose first port fails with a retryable error part, routedModel, cachedModel with an empty cache, cachedModel with a cache pre-filled by a first pass, and rateLimited, each around fakeModel([scenario.reply]), when modelPortContract runs, then every case passes for each of the five', async () => {
    const failures: string[] = []
    // A first pass through cachedModel fills the cache; the second serves every case from it,
    // over a port with no scripted turn, so that a miss fails.
    const prefilled = memoryCache()
    for (const { run } of modelPortContract((scenario) =>
      cachedModel(fakeModel([scenario.reply]), prefilled),
    )) {
      await run().catch(() => {})
    }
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
      'cachedModel, empty cache': modelPortContract((scenario) =>
        cachedModel(fakeModel([scenario.reply]), memoryCache()),
      ),
      'cachedModel, pre-filled cache': modelPortContract(() =>
        cachedModel(fakeModel([]), prefilled),
      ),
      rateLimited: modelPortContract((scenario) =>
        rateLimited(fakeModel([scenario.reply]), {
          acquire: async (_request, signal) => signal.throwIfAborted(),
        }),
      ),
    }
    for (const [combinator, cases] of Object.entries(ports)) {
      for (const { name, run } of cases) {
        await run().catch((error: unknown) => failures.push(`${combinator}: ${name}: ${error}`))
      }
    }
    expect(failures).toEqual([])
  })
})

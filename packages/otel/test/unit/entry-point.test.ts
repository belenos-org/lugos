// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The package resolves through its published entry point and exports exactly its public API.
import { describe, expect, it } from 'vitest'

describe('@lugos/otel entry point', () => {
  it('exports GEN_AI_SEMCONV and tracedAgent', async () => {
    const entry = await import('@lugos/otel')
    expect(Object.keys(entry).sort()).toEqual(['GEN_AI_SEMCONV', 'tracedAgent'])
  })
})

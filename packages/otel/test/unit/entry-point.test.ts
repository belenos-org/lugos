// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The package resolves through its published entry point and exports exactly its public API.
import { describe, expect, it } from 'vitest'

describe('@lugos/otel entry point', () => {
  it('exports nothing until M6 implements it', async () => {
    const entry = await import('@lugos/otel')
    expect(Object.keys(entry)).toEqual([])
  })
})

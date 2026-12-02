// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The package resolves through its published entry point and exports exactly its public API.
import { describe, expect, it } from 'vitest'

describe('@lugos/a2a entry point', () => {
  it('exports connectA2a and nothing else at run time', async () => {
    const entry = await import('@lugos/a2a')
    expect(Object.keys(entry)).toEqual(['connectA2a'])
  })
})

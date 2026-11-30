// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The entry point exports exactly the public API.
import { describe, expect, it } from 'vitest'

describe('@lugos/tools entry point', () => {
  it('exports defineTool and nothing else at run time', async () => {
    const entry = await import('@lugos/tools')
    expect(Object.keys(entry).sort()).toEqual(['defineTool'])
  })
})

// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The entry point: it exports the plugin and nothing else.
import { describe, expect, it } from 'vitest'

describe('@lugos/elysia entry point', () => {
  it('exports lugos only', async () => {
    const entry = await import('@lugos/elysia')
    expect(Object.keys(entry)).toEqual(['lugos'])
  })
})

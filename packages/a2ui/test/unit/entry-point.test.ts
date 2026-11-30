// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The entry point exports the four functions and nothing else at run time.
import { describe, expect, it } from 'vitest'

describe('@lugos/a2ui entry point', () => {
  it('exports readCatalog, checkMessages, a2uiPayload and a2uiActivity', async () => {
    const entry = await import('@lugos/a2ui')
    expect(Object.keys(entry).sort()).toEqual([
      'a2uiActivity',
      'a2uiPayload',
      'checkMessages',
      'readCatalog',
    ])
  })
})

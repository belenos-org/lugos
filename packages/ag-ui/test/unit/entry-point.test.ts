// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The package resolves through its published entry point and exports exactly its public API.
import { describe, expect, it } from 'vitest'

describe('@lugos/ag-ui entry point', () => {
  it('exports aguiEvents and aguiHandler', async () => {
    const entry = await import('@lugos/ag-ui')
    expect(Object.keys(entry).sort()).toEqual(['aguiEvents', 'aguiHandler'])
  })
})

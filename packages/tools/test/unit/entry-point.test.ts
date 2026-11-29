// SPDX-License-Identifier: CECILL-C
// The package skeleton: its entry point resolves and exports nothing yet.
import { describe, expect, it } from 'vitest'

describe('@lugos/tools skeleton', () => {
  it('resolves its entry point, which exports nothing yet', async () => {
    const entry = await import('@lugos/tools')
    expect(Object.keys(entry)).toEqual([])
  })
})

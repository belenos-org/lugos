// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Unit tests of denyNetwork: targets, idempotent restore and stacking.
import { describe, expect, it } from 'vitest'
import { denyNetwork } from '../../src/deny-network.ts'

describe('denyNetwork', () => {
  it('records the URL of a Request and of a URL object', async () => {
    const scoped = denyNetwork()
    try {
      await expect(fetch(new Request('https://example.invalid/a'))).rejects.toThrow()
      await expect(fetch(new URL('https://example.invalid/b'))).rejects.toThrow()
    } finally {
      scoped.restore()
    }
    expect(scoped.attempts.map((attempt) => attempt.target)).toEqual([
      'https://example.invalid/a',
      'https://example.invalid/b',
    ])
  })

  it('records an attempt only in the innermost instance and restores in reverse order', async () => {
    const outer = denyNetwork()
    const inner = denyNetwork()
    await expect(fetch('https://example.invalid/')).rejects.toThrow()
    inner.restore()
    inner.restore()
    expect(inner.attempts).toHaveLength(1)
    expect(outer.attempts).toHaveLength(0)
    await expect(fetch('https://example.invalid/')).rejects.toThrow()
    outer.restore()
    expect(outer.attempts).toHaveLength(1)
  })
})

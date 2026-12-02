// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: make a test suite fail when any test reaches the network, with denyNetwork
// (docs/guides/testing.md, "The steps", step 1, and "Failure cases"). A suite installs one
// denial in a preload file and checks after each test that `attempts` did not grow; these tests
// stack a scoped denial on top of that suite-wide one and restore it.
import { denyNetwork, type NetworkAttempt, type NetworkDenial } from '@lugos/testing/deny-network'
import { describe, expect, expectTypeOf, it } from 'vitest'

describe('forbid network access in tests', () => {
  it('FR-K2: given a scoped denyNetwork, when fetch, WebSocket and EventSource are used, then each is refused and recorded, and restore puts the previous globals back', async () => {
    const previous = [
      globalThis.fetch,
      globalThis.WebSocket,
      Reflect.get(globalThis, 'EventSource'),
    ]
    const denial = denyNetwork()
    try {
      // Code under test that catches the error still leaves its attempt in `attempts`.
      const refused = await fetch('https://example.invalid/v1').then(
        () => 'reached',
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      )
      expect(refused).toBe(
        'denyNetwork: fetch to https://example.invalid/v1 refused (tests run offline)',
      )
      expect(() => new WebSocket('wss://example.invalid/ws')).toThrow(/refused/)
      expect(() => new EventSource('https://example.invalid/sse')).toThrow(/refused/)
      expect(denial.attempts).toEqual([
        { api: 'fetch', target: 'https://example.invalid/v1' },
        { api: 'WebSocket', target: 'wss://example.invalid/ws' },
        { api: 'EventSource', target: 'https://example.invalid/sse' },
      ])
    } finally {
      denial.restore()
    }
    expect([
      globalThis.fetch,
      globalThis.WebSocket,
      Reflect.get(globalThis, 'EventSource'),
    ]).toEqual(previous)
    expect(globalThis.fetch).toBe(previous[0])
    expectTypeOf(denial).toEqualTypeOf<NetworkDenial>()
    expectTypeOf(denial.attempts).toEqualTypeOf<readonly NetworkAttempt[]>()
  })

  it('given a fetch of a Request or of a URL object, when it is refused, then the attempt records its URL as text', async () => {
    const denial = denyNetwork()
    try {
      await expect(fetch(new Request('https://example.invalid/a'))).rejects.toThrow(/refused/)
      await expect(fetch(new URL('https://example.invalid/b'))).rejects.toThrow(/refused/)
    } finally {
      denial.restore()
    }
    expect(denial.attempts.map((attempt) => attempt.target)).toEqual([
      'https://example.invalid/a',
      'https://example.invalid/b',
    ])
  })

  it('given two stacked denials, when a fetch is refused and both are restored in reverse order, even twice, then only the innermost records it and the globals are those from before', async () => {
    const before = globalThis.fetch
    const outer = denyNetwork()
    const inner = denyNetwork()
    await expect(fetch('https://example.invalid/')).rejects.toThrow(/refused/)
    inner.restore()
    expect([inner.attempts.length, outer.attempts.length]).toEqual([1, 0])

    await expect(fetch('https://example.invalid/')).rejects.toThrow(/refused/)
    outer.restore()
    expect(outer.attempts).toHaveLength(1)

    // restore() is idempotent: a late second call does not reinstall the inner stand-ins.
    inner.restore()
    expect(globalThis.fetch).toBe(before)
  })
})

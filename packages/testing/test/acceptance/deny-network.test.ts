// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-K2: network denial, exercised through a scoped instance stacked on the suite-wide one.
import { describe, expect, it } from 'vitest'
import { denyNetwork } from '../../src/deny-network.ts'

describe('denyNetwork', () => {
  it('FR-K2: given a scoped denyNetwork, when fetch, WebSocket and EventSource are used, then each is refused and recorded, and restore puts the previous globals back', async () => {
    const previous = [
      globalThis.fetch,
      globalThis.WebSocket,
      Reflect.get(globalThis, 'EventSource'),
    ]
    const scoped = denyNetwork()
    try {
      await expect(fetch('https://example.invalid/v1')).rejects.toThrow(/refused/)
      expect(() => new WebSocket('wss://example.invalid/ws')).toThrow(/refused/)
      expect(() => new EventSource('https://example.invalid/sse')).toThrow(/refused/)
      expect(scoped.attempts).toEqual([
        { api: 'fetch', target: 'https://example.invalid/v1' },
        { api: 'WebSocket', target: 'wss://example.invalid/ws' },
        { api: 'EventSource', target: 'https://example.invalid/sse' },
      ])
    } finally {
      scoped.restore()
    }
    expect([
      globalThis.fetch,
      globalThis.WebSocket,
      Reflect.get(globalThis, 'EventSource'),
    ]).toEqual(previous)
    expect(globalThis.fetch).toBe(previous[0])
  })
})

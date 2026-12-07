// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The transport wrapper that keeps request ids unique across connections.
import type { JSONRPCMessage, Transport } from '@modelcontextprotocol/client'
import { describe, expect, it } from 'vitest'
import { distinctIds } from '../../src/runtime/distinct-ids.ts'

/** A transport that records what it sends and lets the test deliver messages. */
function recording(optional: boolean) {
  const sent: JSONRPCMessage[] = []
  const versions: string[] = []
  const inner: Transport = {
    start: async () => {},
    close: async () => {},
    send: async (message) => {
      sent.push(message)
    },
    hasPerRequestStream: true,
    sessionId: 'session-9',
    ...(optional && {
      setProtocolVersion: (version: string) => versions.push(version),
      setSupportedProtocolVersions: (list: string[]) => versions.push(...list),
    }),
  }
  return { inner, sent, versions }
}

describe('distinctIds', () => {
  it('tags request ids and cancellations, restores response ids, and passes everything else through to the inner transport', async () => {
    const { inner, sent } = recording(true)
    const outer = distinctIds(inner, 'T:')
    const received: JSONRPCMessage[] = []
    outer.onmessage = (message) => received.push(message)

    await outer.send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'a' } })
    await outer.send({ jsonrpc: '2.0', id: 'listen:0', method: 'subscriptions/listen' })
    await outer.send({
      jsonrpc: '2.0',
      method: 'notifications/cancelled',
      params: { requestId: 1, reason: 'aborted' },
    })
    await outer.send({ jsonrpc: '2.0', method: 'notifications/cancelled' })
    await outer.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: {} })
    await outer.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    await outer.send({ jsonrpc: '2.0', id: 'server-1', result: {} })
    expect(sent).toEqual([
      { jsonrpc: '2.0', id: 'T:1', method: 'tools/call', params: { name: 'a' } },
      { jsonrpc: '2.0', id: 'T:"listen:0"', method: 'subscriptions/listen' },
      {
        jsonrpc: '2.0',
        method: 'notifications/cancelled',
        params: { requestId: 'T:1', reason: 'aborted' },
      },
      { jsonrpc: '2.0', method: 'notifications/cancelled' },
      { jsonrpc: '2.0', method: 'notifications/cancelled', params: {} },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 'server-1', result: {} },
    ])

    const deliver = (message: JSONRPCMessage) => inner.onmessage?.(message)
    deliver({ jsonrpc: '2.0', id: 'T:1', result: { ok: true } })
    deliver({ jsonrpc: '2.0', id: 'T:"listen:0"', error: { code: -1, message: 'no' } })
    deliver({ jsonrpc: '2.0', id: 'other', result: {} })
    deliver({ jsonrpc: '2.0', id: 7, result: {} })
    deliver({ jsonrpc: '2.0', id: 'T:null', result: {} })
    deliver({ jsonrpc: '2.0', id: 3, method: 'ping' })
    deliver({ jsonrpc: '2.0', method: 'notifications/message', params: {} })
    expect(received).toEqual([
      { jsonrpc: '2.0', id: 1, result: { ok: true } },
      { jsonrpc: '2.0', id: 'listen:0', error: { code: -1, message: 'no' } },
      { jsonrpc: '2.0', id: 'other', result: {} },
      { jsonrpc: '2.0', id: 7, result: {} },
      { jsonrpc: '2.0', id: 'T:null', result: {} },
      { jsonrpc: '2.0', id: 3, method: 'ping' },
      { jsonrpc: '2.0', method: 'notifications/message', params: {} },
    ])

    // Everything else passes through to the inner transport.
    const full = recording(true)
    const passing = distinctIds(full.inner, 'T:')
    expect(passing.hasPerRequestStream).toBe(true)
    expect(passing.sessionId).toBe('session-9')
    passing.setProtocolVersion?.('2026-07-28')
    passing.setSupportedProtocolVersions?.(['2026-07-28'])
    expect(full.versions).toEqual(['2026-07-28', '2026-07-28'])
    const seen: string[] = []
    passing.onclose = () => seen.push('close')
    passing.onerror = (error) => seen.push(error.message)
    full.inner.onclose?.()
    full.inner.onerror?.(new Error('broken'))
    await passing.start()
    await passing.close()
    expect(seen).toEqual(['close', 'broken'])
    // A transport without the optional setters: the wrapper's setters do nothing.
    const bare = recording(false)
    const wrapped = distinctIds(bare.inner, 'T:')
    wrapped.setProtocolVersion?.('2026-07-28')
    wrapped.setSupportedProtocolVersions?.(['2026-07-28'])
    expect(bare.versions).toEqual([])
  })
})

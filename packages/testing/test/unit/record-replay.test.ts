// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Unit tests of recordReplay matching, ordering and key-like detection.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findKeyLike, recordReplay } from '../../src/index.ts'

const dirs: string[] = []
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'lugos-cassettes-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('findKeyLike', () => {
  it.each([
    ['a bearer token', 'Authorization: Bearer abcDEF123456789xyz'],
    ['an sk- key', 'key sk-proj-AbCdEf0123456789ghij'],
    ['a UUID-shaped key', 'secret 0f9e8d7c-6b5a-4f3e-9d2c-1b0a9f8e7d6c'],
    ['a long hex string', 'k=0123456789abcdef0123456789abcdef'],
    ['a long base64 string', 'k=QWxhZGRpbjpvcGVuIHNlc2FtZTEyMzQ1Njc4OTBhYmNkZWY='],
  ])('finds %s', (_name, text) => {
    expect(findKeyLike(text)).toHaveLength(1)
  })

  it('ignores ordinary text and short ids', () => {
    expect(findKeyLike('{"id":"chatcmpl-123","model":"m","content":"Hello, world!"}')).toEqual([])
  })
})

describe('recordReplay', () => {
  it('replays recorded interactions, in order for identical requests, and refuses a third', async () => {
    const dir = tempDir()
    let count = 0
    const upstream = async () =>
      new Response(`reply ${++count}`, { status: count === 1 ? 429 : 200 })
    const record = recordReplay({ dir, mode: 'record', fetch: upstream })
    await record('https://example.invalid/x', { method: 'POST', body: '{"q":1}' })
    await record('https://example.invalid/x', { method: 'POST', body: '{"q":1}' })

    const replay = recordReplay({ dir, mode: 'replay' })
    const first = await replay(
      new Request('https://example.invalid/x', { method: 'POST', body: '{"q":1}' }),
    )
    const second = await replay('https://example.invalid/x', { method: 'POST', body: '{"q":1}' })
    expect([first.status, await first.text()]).toEqual([429, 'reply 1'])
    expect([second.status, await second.text()]).toEqual([200, 'reply 2'])
    await expect(
      replay('https://example.invalid/x', { method: 'POST', body: '{"q":1}' }),
    ).rejects.toThrow(/no cassette .* POST https:\/\/example.invalid\/x/)
  })

  it('distinguishes the method and the body', async () => {
    const dir = tempDir()
    const record = recordReplay({ dir, mode: 'record', fetch: async () => new Response('ok') })
    await record('https://example.invalid/x')
    const replay = recordReplay({ dir, mode: 'replay' })
    await expect(
      replay('https://example.invalid/x', { method: 'POST', body: 'a' }),
    ).rejects.toThrow()
    expect(await (await replay('https://example.invalid/x')).text()).toBe('ok')
  })

  it('rejects a cassette whose multipart body has a malformed part', async () => {
    const dir = tempDir()
    const request = { method: 'POST', url: 'https://example.invalid/x', headers: {} }
    const response = { status: 200, headers: {}, body: 'ok' }
    const body = { multipart: [{ name: 'file', filename: 'a.wav', size: 1 }] }
    writeFileSync(
      join(dir, '001.json'),
      JSON.stringify({ request: { ...request, body }, response }),
    )
    await expect(
      recordReplay({ dir, mode: 'replay' })('https://example.invalid/x', { method: 'POST' }),
    ).rejects.toThrow(/is not a cassette/)
  })

  it('compares a malformed multipart body as text', async () => {
    const dir = tempDir()
    const record = recordReplay({ dir, mode: 'record', fetch: async () => new Response('ok') })
    const init = {
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data; boundary=b' },
      body: '--b\r\nno blank line',
    }
    await record('https://example.invalid/x', init)
    const replay = recordReplay({ dir, mode: 'replay' })
    expect(await (await replay('https://example.invalid/x', init)).text()).toBe('ok')
  })

  it('throws in replay mode when the folder does not exist', async () => {
    const replay = recordReplay({ dir: join(tempDir(), 'missing'), mode: 'replay' })
    await expect(replay('https://example.invalid/')).rejects.toThrow(/no cassette/)
  })
})

describe('recordReplay and abort', () => {
  it.each(['replay', 'record'] as const)(
    'rejects in %s mode with the unwrapped reason of an aborted signal, before any exchange',
    async (mode) => {
      const dir = tempDir()
      const controller = new AbortController()
      controller.abort()
      let upstreamCalls = 0
      const replay = recordReplay({
        dir,
        mode,
        fetch: async () => {
          upstreamCalls += 1
          return new Response('{}')
        },
      })
      await expect(
        replay('https://api.example.invalid/v1/chat', {
          method: 'POST',
          signal: controller.signal,
        }),
      ).rejects.toBe(controller.signal.reason)
      expect(upstreamCalls).toBe(0)
    },
  )
})

// SPDX-License-Identifier: CECILL-C
// FR-K3 and FR-K4: replaying and recording cassettes without touching the global fetch.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { recordReplay } from '../../src/index.ts'

const dirs: string[] = []
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'lugos-cassettes-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('recordReplay', () => {
  it('FR-K3: given recordReplay in replay mode, when a request has no matching cassette, then it throws, and a matching request returns the recorded response', async () => {
    const dir = tempDir()
    const cassette = {
      request: {
        method: 'POST',
        url: 'https://api.example.invalid/v1/chat',
        headers: {},
        body: '{"a":1,"b":2}',
      },
      response: { status: 201, headers: { 'content-type': 'text/plain' }, body: 'recorded' },
    }
    writeFileSync(join(dir, '001-chat.json'), JSON.stringify(cassette))
    const replay = recordReplay({ dir, mode: 'replay' })

    await expect(
      replay('https://api.example.invalid/v1/other', { method: 'POST', body: '{"a":1}' }),
    ).rejects.toThrow(/no cassette/)
    const response = await replay('https://api.example.invalid/v1/chat', {
      method: 'POST',
      body: '{ "b": 2, "a": 1 }',
    })
    expect(response.status).toBe(201)
    expect(response.headers.get('content-type')).toBe('text/plain')
    expect(await response.text()).toBe('recorded')
  })

  it('FR-K4: given recordReplay in record mode with an Authorization header and a key-like value, when it writes a cassette, then neither secret is in the file', async () => {
    const dir = tempDir()
    const token = 'sk-test0123456789abcdefABCDEF'
    const keyLike = '0f9e8d7c-6b5a-4f3e-9d2c-1b0a9f8e7d6c'
    const seen: string[] = []
    const upstream = async (input: string | URL | Request, init?: RequestInit) => {
      seen.push(new Request(input, init).headers.get('authorization') ?? '')
      return new Response(JSON.stringify({ echo: keyLike }), { status: 200 })
    }
    const record = recordReplay({ dir, mode: 'record', fetch: upstream })

    const response = await record('https://api.example.invalid/v1/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ secret: keyLike, prompt: 'hi' }),
    })

    expect(await response.json()).toEqual({ echo: keyLike })
    expect(seen).toEqual([`Bearer ${token}`])
    const files = readdirSync(dir)
    expect(files).toHaveLength(1)
    const written = readFileSync(join(dir, files[0] ?? ''), 'utf8')
    expect(written).toContain('api.example.invalid/v1/chat')
    expect(written).not.toContain(token)
    expect(written).not.toContain(keyLike)
  })
})

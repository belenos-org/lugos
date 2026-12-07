// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: record the HTTP exchanges of a test once, into cassettes that hold no secret, and check
// a text for key-like values with findKeyLike (docs/guides/testing.md, "HTTP through
// cassettes"). Recording reaches a real service only through the fetch function it is given:
// here a stand-in, so the test stays offline. Replay is in replay-recorded-http-exchanges.test.ts.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  type Cassette,
  type CassetteBody,
  type CassetteFormField,
  type Fetch,
  findKeyLike,
  recordReplay,
} from '@lugos/testing'
import { afterEach, describe, expect, expectTypeOf, it } from 'vitest'

const dirs: string[] = []
const cassetteDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'lugos-cassettes-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** The one cassette file in `dir`, as text. */
const onlyCassette = (dir: string) => {
  const files = readdirSync(dir)
  expect(files).toHaveLength(1)
  return readFileSync(join(dir, files[0] ?? ''), 'utf8')
}

describe('record HTTP exchanges without secrets', () => {
  it('FR-K4: given recordReplay in record mode with an Authorization header and a key-like value, when it writes a cassette, then neither secret is in the file', async () => {
    const dir = cassetteDir()
    const token = 'sk-test0123456789abcdefABCDEF'
    const keyLike = '0f9e8d7c-6b5a-4f3e-9d2c-1b0a9f8e7d6c'
    const sent: string[] = []
    // The service stand-in; in a real recording, the global fetch or your own.
    const service: Fetch = async (input, init) => {
      sent.push(new Request(input, init).headers.get('authorization') ?? '')
      return new Response(JSON.stringify({ echo: keyLike }), { status: 200 })
    }
    const record = recordReplay({ dir, mode: 'record', fetch: service })

    const response = await record('https://api.example.invalid/v1/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ secret: keyLike, prompt: 'hi' }),
    })

    // The service and the caller see the real values; only the file is redacted.
    expect(await response.json()).toEqual({ echo: keyLike })
    expect(sent).toEqual([`Bearer ${token}`])
    // One file per exchange, named <nnn>-<method>-<path>.json, so they replay in order.
    expect(readdirSync(dir)).toEqual(['001-post-v1-chat.json'])
    const written = onlyCassette(dir)
    expect(written).toContain('api.example.invalid/v1/chat')
    expect(written).not.toContain(token)
    expect(written).not.toContain(keyLike)
    expect(findKeyLike(written)).toEqual([])
  })

  it('FR-AU6: given recording with authorization, api-key, x-api-key and a header listed in redactHeaders, when cassettes are written, then none of the values is in the files', async () => {
    const dir = cassetteDir()
    // Short, plain values: only header redaction can remove them, not the key-like scan.
    const secrets = {
      authorization: 'Basic plain-authz',
      'api-key': 'plain-api-key',
      'x-api-key': 'plain-x-api-key',
      'x-tenant-secret': 'plain-tenant',
    }
    const record = recordReplay({
      dir,
      mode: 'record',
      fetch: async () => new Response('ok', { status: 200, headers: secrets }),
      // Header names are case-insensitive.
      redactHeaders: ['X-Tenant-Secret'],
    })

    await record('https://api.example.invalid/v1/chat', {
      method: 'POST',
      headers: { ...secrets, 'content-type': 'application/json' },
      body: '{}',
    })

    const written = onlyCassette(dir)
    const cassette: Cassette = JSON.parse(written)
    expect(cassette.request.headers['x-tenant-secret']).toBe('[REDACTED]')
    expect(cassette.response.headers['x-tenant-secret']).toBe('[REDACTED]')
    expect(cassette.request.headers.authorization).toBe('[REDACTED]')
    for (const value of Object.values(secrets)) expect(written).not.toContain(value)
  })

  it('given a multipart upload, when it is recorded, then the cassette keeps its fields without the boundary, and the file as its size and SHA-256 digest rather than its bytes', async () => {
    const dir = cassetteDir()
    const record = recordReplay({ dir, mode: 'record', fetch: async () => new Response('ok') })
    const form = new FormData()
    form.append('model', 'm')
    const audio = Uint8Array.from({ length: 256 }, (_, index) => index)
    form.append('file', new Blob([audio], { type: 'audio/wav' }), 'a.wav')

    await record('https://api.example.invalid/v1/audio/transcriptions', {
      method: 'POST',
      body: form,
    })

    const written = onlyCassette(dir)
    const fields: CassetteFormField[] = [
      { name: 'model', value: 'm' },
      {
        name: 'file',
        filename: 'a.wav',
        type: 'audio/wav',
        size: 256,
        // In groups of eight, so that the secret scan does not take the digest for a key.
        sha256: '40aff2e9 d2d8922e 47afd464 8e696749 7158785f bd1da870 e7110266 bf944880',
      },
    ]
    const body: CassetteBody = { multipart: fields }
    expect(JSON.parse(written).request.body).toEqual(body)
    expect(findKeyLike(written)).toEqual([])
  })

  it('given texts with and without keys, when findKeyLike scans them, then it finds bearer tokens, sk- keys, UUID-shaped keys and long hex or base64 strings, and ignores ordinary text and short ids', () => {
    expect(findKeyLike('Authorization: Bearer abcDEF123456789xyz')).toHaveLength(1)
    expect(findKeyLike('key sk-proj-AbCdEf0123456789ghij')).toHaveLength(1)
    expect(findKeyLike('secret 0f9e8d7c-6b5a-4f3e-9d2c-1b0a9f8e7d6c')).toEqual([
      '0f9e8d7c-6b5a-4f3e-9d2c-1b0a9f8e7d6c',
    ])
    expect(findKeyLike('k=0123456789abcdef0123456789abcdef')).toHaveLength(1)
    expect(findKeyLike('k=QWxhZGRpbjpvcGVuIHNlc2FtZTEyMzQ1Njc4OTBhYmNkZWY=')).toHaveLength(1)
    expect(findKeyLike('{"id":"chatcmpl-123","model":"m","content":"Hello, world!"}')).toEqual([])
    expectTypeOf(findKeyLike).returns.toEqualTypeOf<string[]>()
  })

  it('given cookies, a token header, a key in the URL and a key in a form field, when the exchange is recorded, then none of them is in the cassette', async () => {
    const dir = cassetteDir()
    const key = 'sk-live0123456789abcdefABCDEF'
    const secrets = ['session=plain-cookie', 'id=plain-set-cookie', 'plain-auth-token', key]
    const record = recordReplay({
      dir,
      mode: 'record',
      fetch: async () => new Response('ok', { headers: { 'set-cookie': 'id=plain-set-cookie' } }),
    })
    const form = new FormData()
    form.append('prompt', 'hi')
    form.append('token', key)

    await record(`https://api.example.invalid/v1/upload?api_key=${key}`, {
      method: 'POST',
      headers: { cookie: 'session=plain-cookie', 'x-auth-token': 'plain-auth-token' },
      body: form,
    })

    const written = onlyCassette(dir)
    const cassette: Cassette = JSON.parse(written)
    expect(cassette.request.headers.cookie).toBe('[REDACTED]')
    expect(cassette.request.headers['x-auth-token']).toBe('[REDACTED]')
    expect(cassette.response.headers['set-cookie']).toBe('[REDACTED]')
    expect(cassette.request.url).toBe('https://api.example.invalid/v1/upload?api_key=[REDACTED]')
    expect(cassette.request.body).toEqual({
      multipart: [
        { name: 'prompt', value: 'hi' },
        { name: 'token', value: '[REDACTED]' },
      ],
    })
    for (const secret of secrets) expect(written).not.toContain(secret)
    expect(findKeyLike(written)).toEqual([])
  })
})

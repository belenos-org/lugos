// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-K3 and FR-K4: replaying and recording cassettes without touching the global fetch, and
// multipart bodies matched field by field whatever their boundary.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

const url = 'https://api.example.invalid/v1/audio/transcriptions'
const binary = Uint8Array.from({ length: 256 }, (_, index) => index)

/** A form posted as the runtime encodes it, with the runtime's own random boundary. */
function formPost(file: Uint8Array<ArrayBuffer>): RequestInit {
  const form = new FormData()
  form.append('model', 'm')
  form.append('file', new Blob([file], { type: 'audio/wav' }), 'a.wav')
  return { method: 'POST', body: form }
}

/** The same form written by hand, with a chosen boundary. */
function handPost(boundary: string, file: Uint8Array<ArrayBuffer>): RequestInit {
  const encoder = new TextEncoder()
  const head = encoder.encode(
    `--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\nm\r\n` +
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.wav"\r\n` +
      'Content-Type: audio/wav\r\n\r\n',
  )
  const tail = encoder.encode(`\r\n--${boundary}--\r\n`)
  return {
    method: 'POST',
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    body: new Uint8Array([...head, ...file, ...tail]),
  }
}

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

  it('FR-AU6: given recording with authorization, api-key, x-api-key and a header listed in redactHeaders, when cassettes are written, then none of the values is in the files', async () => {
    const dir = tempDir()
    // Short, plain values: only header redaction can remove them, not the key-like scan.
    const secrets = {
      authorization: 'Basic plain-authz',
      'api-key': 'plain-api-key',
      'x-api-key': 'plain-x-api-key',
      'X-Tenant-Secret': 'plain-tenant',
    }
    const upstream = async () => new Response('ok', { status: 200, headers: secrets })
    const record = recordReplay({
      dir,
      mode: 'record',
      fetch: upstream,
      redactHeaders: ['x-tenant-secret'],
    })

    await record('https://api.example.invalid/v1/chat', {
      method: 'POST',
      headers: { ...secrets, 'content-type': 'application/json' },
      body: '{}',
    })

    const files = readdirSync(dir)
    expect(files).toHaveLength(1)
    const written = readFileSync(join(dir, files[0] ?? ''), 'utf8')
    const cassette = JSON.parse(written)
    expect(cassette.request.headers['x-tenant-secret']).toBe('[REDACTED]')
    expect(cassette.response.headers['x-tenant-secret']).toBe('[REDACTED]')
    for (const value of Object.values(secrets)) expect(written).not.toContain(value)
  })

  it('matches a multipart request field by field whatever its boundary, and not when the file differs', async () => {
    const dir = tempDir()
    const record = recordReplay({ dir, mode: 'record', fetch: async () => new Response('ok') })
    await record(url, formPost(binary))
    await record(url, formPost(binary))

    const replay = recordReplay({ dir, mode: 'replay' })
    await expect(replay(url, handPost('first-boundary', binary))).resolves.toMatchObject({
      status: 200,
    })
    await expect(replay(url, handPost('other-boundary', binary.slice(1)))).rejects.toThrow(
      /no cassette/,
    )
    await expect(replay(url, formPost(binary))).resolves.toMatchObject({ status: 200 })
  })

  it('records a multipart body as boundary-free fields, with a file as its size and digest rather than its bytes', async () => {
    const dir = tempDir()
    const record = recordReplay({ dir, mode: 'record', fetch: async () => new Response('ok') })

    await record(url, formPost(binary))

    const files = readdirSync(dir)
    expect(files).toHaveLength(1)
    const written = readFileSync(join(dir, files[0] ?? ''), 'utf8')
    expect(JSON.parse(written).request.body).toEqual({
      multipart: [
        { name: 'model', value: 'm' },
        {
          name: 'file',
          filename: 'a.wav',
          type: 'audio/wav',
          size: 256,
          sha256: '40aff2e9 d2d8922e 47afd464 8e696749 7158785f bd1da870 e7110266 bf944880',
        },
      ],
    })
    expect(findKeyLike(written)).toEqual([])
  })
})

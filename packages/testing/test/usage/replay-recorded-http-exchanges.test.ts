// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: test code that speaks HTTP offline, by passing it a fetch function that replays
// recorded cassettes (docs/guides/testing.md, "HTTP through cassettes", and "Failure cases").
// recordReplay never patches the global fetch: pass the function it returns wherever an
// adapter accepts one. Recording is in record-http-exchanges-without-secrets.test.ts.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Cassette, type Fetch, type RecordReplayOptions, recordReplay } from '@lugos/testing'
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

/** The code under test: a client that takes its fetch function, as every lugos adapter does. */
const weatherClient = (fetch: Fetch) => ({
  async today(city: string) {
    const response = await fetch('https://api.example.invalid/v1/weather', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ city, units: 'metric' }),
    })
    return { status: response.status, text: await response.text() }
  },
})

/** Records each request through a stand-in service, then returns a replaying fetch. */
const recorded = async (
  dir: string,
  replies: readonly string[],
  requests: (f: Fetch) => Promise<unknown>,
) => {
  let index = 0
  const service: Fetch = async () => new Response(replies[index++] ?? 'none', { status: 200 })
  await requests(recordReplay({ dir, mode: 'record', fetch: service }))
  return recordReplay({ dir, mode: 'replay' })
}

describe('replay recorded HTTP exchanges', () => {
  it('FR-K3: given recordReplay in replay mode, when a request has no matching cassette, then it throws, and a matching request returns the recorded response', async () => {
    const dir = cassetteDir()
    const cassette: Cassette = {
      request: {
        method: 'POST',
        url: 'https://api.example.invalid/v1/weather',
        headers: {},
        body: '{"units":"metric","city":"Paris"}',
      },
      response: { status: 201, headers: { 'content-type': 'text/plain' }, body: 'sunny' },
    }
    writeFileSync(join(dir, '001-post-v1-weather.json'), JSON.stringify(cassette))
    const options: RecordReplayOptions = { dir, mode: 'replay' }
    const client = weatherClient(recordReplay(options))

    // JSON bodies match with their keys sorted, so key order does not matter.
    expect(await client.today('Paris')).toEqual({ status: 201, text: 'sunny' })
    // The error a user meets most: the request changed, so no cassette matches.
    await expect(client.today('Lyon')).rejects.toThrow(
      `recordReplay: no cassette in ${dir} matches POST https://api.example.invalid/v1/weather`,
    )
    expectTypeOf(recordReplay(options)).toEqualTypeOf<Fetch>()
  })

  it('given two recorded identical requests, when they are replayed, then each gets its own response in order, and a third is refused', async () => {
    const dir = cassetteDir()
    const replay = await recorded(dir, ['first', 'second'], async (fetch) => {
      await weatherClient(fetch).today('Paris')
      await weatherClient(fetch).today('Paris')
    })
    const client = weatherClient(replay)

    expect(await client.today('Paris')).toEqual({ status: 200, text: 'first' })
    expect(await client.today('Paris')).toEqual({ status: 200, text: 'second' })
    await expect(client.today('Paris')).rejects.toThrow(/no cassette/)
  })

  it('given a recorded GET, when a POST or another body is sent to the same URL, then no cassette matches; a Request object matches like its parts', async () => {
    const dir = cassetteDir()
    const url = 'https://api.example.invalid/v1/models'
    const replay = await recorded(dir, ['models', 'again'], async (fetch) => {
      await fetch(url)
      await fetch(url)
    })

    await expect(replay(url, { method: 'POST' })).rejects.toThrow(/no cassette .* POST/)
    await expect(replay(url, { method: 'POST', body: 'a' })).rejects.toThrow(/no cassette/)
    expect(await (await replay(new Request(url))).text()).toBe('models')
    expect(await (await replay(url, { method: 'GET' })).text()).toBe('again')
  })

  it('given a multipart upload, when it is replayed with another boundary, then it matches field by field; another file does not match', async () => {
    const dir = cassetteDir()
    const url = 'https://api.example.invalid/v1/audio/transcriptions'
    const audio = Uint8Array.from({ length: 256 }, (_, index) => index)
    const upload = (file: Uint8Array<ArrayBuffer>): RequestInit => {
      const form = new FormData()
      form.append('model', 'm')
      form.append('file', new Blob([file], { type: 'audio/wav' }), 'a.wav')
      return { method: 'POST', body: form }
    }
    /** The same form written by hand, with a chosen boundary. */
    const byHand = (boundary: string, file: Uint8Array<ArrayBuffer>): RequestInit => {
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
    const replay = await recorded(dir, ['one', 'two'], async (fetch) => {
      await fetch(url, upload(audio))
      await fetch(url, upload(audio))
    })

    expect(await (await replay(url, byHand('first-boundary', audio))).text()).toBe('one')
    await expect(replay(url, byHand('other', audio.slice(1)))).rejects.toThrow(/no cassette/)
    expect(await (await replay(url, upload(audio))).text()).toBe('two')
  })

  it('given a malformed multipart body, when it is recorded and replayed, then it matches as text', async () => {
    const dir = cassetteDir()
    const url = 'https://api.example.invalid/v1/upload'
    const init = {
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data; boundary=b' },
      body: '--b\r\nno blank line',
    }
    const replay = await recorded(dir, ['ok'], (fetch) => fetch(url, init))
    expect(await (await replay(url, init)).text()).toBe('ok')
  })

  it('given a folder that does not exist, a file that is not a cassette, or an aborted signal, when a request is replayed, then it rejects', async () => {
    const url = 'https://api.example.invalid/v1/chat'
    const missing = recordReplay({ dir: join(cassetteDir(), 'missing'), mode: 'replay' })
    await expect(missing(url)).rejects.toThrow(/no cassette/)

    const dir = cassetteDir()
    const malformed = { multipart: [{ name: 'file', filename: 'a.wav', size: 1 }] }
    writeFileSync(
      join(dir, '001.json'),
      JSON.stringify({
        request: { method: 'POST', url, headers: {}, body: malformed },
        response: { status: 200, headers: {}, body: 'ok' },
      }),
    )
    await expect(recordReplay({ dir, mode: 'replay' })(url, { method: 'POST' })).rejects.toThrow(
      /is not a cassette/,
    )

    // Like fetch, an aborted signal rejects with its reason, before any exchange.
    for (const mode of ['replay', 'record'] as const) {
      const controller = new AbortController()
      controller.abort()
      let exchanges = 0
      const fetch = recordReplay({
        dir: cassetteDir(),
        mode,
        fetch: async () => {
          exchanges += 1
          return new Response('{}')
        },
      })
      await expect(fetch(url, { method: 'POST', signal: controller.signal })).rejects.toBe(
        controller.signal.reason,
      )
      expect(exchanges).toBe(0)
    }
  })
})

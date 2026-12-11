// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: record exchanges whose URL carries a key, and commit cassettes that do not
// (docs/guides/testing.md, "HTTP through cassettes"). Some services take their key as a query
// parameter; recordReplay redacts the value of `key`, `api_key`, `api-key`, `access_token` and
// `token`, whatever its length, and a URL's userinfo, and the same URL still replays.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Cassette, recordReplay } from '@lugos/testing'
import { afterEach, describe, expect, it } from 'vitest'

const dirs: string[] = []
const cassetteDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'lugos-cassettes-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** The cassette files in `dir`, in order, as text. */
const cassettes = (dir: string) =>
  readdirSync(dir)
    .sort()
    .map((file) => readFileSync(join(dir, file), 'utf8'))

describe('keep credentials out of cassette URLs', () => {
  it('given a URL with short values in its key, api_key, api-key, access_token and token parameters, when the exchange is recorded, then the cassette holds none of them and the same URL replays from it', async () => {
    const dir = cassetteDir()
    const record = recordReplay({ dir, mode: 'record', fetch: async () => new Response('ok') })
    const url =
      'https://api.example.invalid/v1/chat?key=AIzaShort39&API_KEY=plain-k2&api-key=plain-k3' +
      '&access_token=plain-k4&token=plain-k5&api-version=2024-10-21&empty='

    await record(url)

    const [written = ''] = cassettes(dir)
    const cassette: Cassette = JSON.parse(written)
    // Whatever their length: a short key escapes the key-like scan, not its parameter's name.
    expect(cassette.request.url).toBe(
      'https://api.example.invalid/v1/chat?key=[REDACTED]&API_KEY=[REDACTED]&api-key=[REDACTED]' +
        '&access_token=[REDACTED]&token=[REDACTED]&api-version=2024-10-21&empty=',
    )
    for (const secret of ['AIzaShort39', 'plain-k2', 'plain-k3', 'plain-k4', 'plain-k5'])
      expect(written).not.toContain(secret)
    const replay = recordReplay({ dir, mode: 'replay' })
    expect(await (await replay(url)).text()).toBe('ok')
  })

  it('given a URL with userinfo, when the exchange is recorded, then no cassette holds the user or the password', async () => {
    const dir = cassetteDir()
    const record = recordReplay({ dir, mode: 'record', fetch: async () => new Response('ok') })

    // Node's Request refuses a URL with userinfo; Bun's takes it, and then the cassette must not.
    const recorded = await record('https://alice:hunter2-pass@api.example.invalid/v1/models').then(
      () => true,
      () => false,
    )

    const written = cassettes(dir)
    expect(written).toHaveLength(recorded ? 1 : 0)
    if (recorded) {
      const cassette: Cassette = JSON.parse(written[0] ?? '')
      expect(cassette.request.url).toBe('https://[REDACTED]@api.example.invalid/v1/models')
    }
    for (const file of written) {
      expect(file).not.toContain('alice')
      expect(file).not.toContain('hunter2-pass')
    }
  })
})

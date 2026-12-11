// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// M22 T2 (ADR 0027 §5 and §11, FR-RPP5): `conformance/fixtures/urls/urls.json`, the URL fixture
// the reference writes for the Rust protocol ports through `urlsFile()` of
// `scripts/conformance/urls.ts`, which `generate.ts` writes and `--check` compares. Each case is a
// string with `URL.canParse`'s verdict and its origin, what `connectMcp` and `connectA2a` do with
// it (as the server URL, the agent URL, an `origins` entry, the card's endpoint, listed or not),
// and what the Rust ports must do: the reference's verdict, but for D-55's two classes (a
// non-ASCII or `xn--` host after percent-decoding, a scheme other than `http` or `https`), which
// they refuse with `config_invalid`. A planted wrong verdict fails naming its case. This file is
// new after the pin `010221ab`.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { compareFiles, generateFiles, PIN, writeFiles } from '../../conformance/fixtures.ts'
import { d55Classes, URLS, type UrlCase, urlsFile, urlsProblems } from '../../conformance/urls.ts'

const root = join(import.meta.dirname, '../../..')
const generated = await urlsFile(PIN)
const text = `${JSON.stringify(generated, null, 2)}\n`
const files = await generateFiles(root)
const byUrl = (url: string): UrlCase => {
  const found = generated.cases.find((each) => each.url === url)
  expect(found, url).toBeDefined()
  return found as UrlCase
}

/** The cases FR-RPP5 and ADR 0027 §5 name, each one a string of the fixture. */
const NAMED = [
  'http://[0:0:0:0:0:0:0:1]:8080/mcp',
  'http://[::1]:8080/mcp',
  'http://0x7f.0.0.1/mcp',
  'http://127.1/mcp',
  'https://agent.test:443/a2a',
  'HTTP://AGENT.TEST/a2a',
  'https://user:secret@agent.test/a2a',
  'https://',
  'http://bücher.de/',
  'http://xn--bcher-kva.de/',
  'http://xn--a.de/',
  'http://%78n--a.de/',
  'ftp://x.org/',
  'ftp://x.org',
]

describe('the URL fixture of the Rust protocol ports (M22 T2)', () => {
  it('FR-RPP5: given the reference at the pin, when urlsFile() writes conformance/fixtures/urls/urls.json twice, then both runs give the same bytes, the tree holds them, and the fixture names itself, version 1, the pin and the reference files it reads', async () => {
    expect(`${JSON.stringify(await urlsFile(PIN), null, 2)}\n`).toBe(text)
    expect(existsSync(join(root, URLS)), URLS).toBe(true)
    expect(readFileSync(join(root, URLS), 'utf8')).toBe(text)
    expect(generated).toMatchObject({ fixture: 'urls', version: 1, pin: PIN })
    expect(generated.sources).toEqual([
      'packages/a2a/src/domain/card.ts',
      'packages/a2a/src/runtime/connect.ts',
      'packages/mcp/src/runtime/connect.ts',
    ])
    expect(await urlsProblems(generated)).toEqual([])
  })

  it('FR-RPP5: given the fixture, when its cases are read, then each has a unique name and URL, the parse, the D-55 classes of its string, and for mcp and each a2a role the reference’s outcome and the Rust ports’ verdict: the reference’s verdict when no D-55 class applies, else config_invalid; the cases of FR-RPP5 are present', () => {
    const names = generated.cases.map((each) => each.name)
    expect(new Set(names).size).toBe(names.length)
    const urls = generated.cases.map((each) => each.url)
    expect(new Set(urls).size).toBe(urls.length)
    for (const url of NAMED) expect(urls, url).toContain(url)
    for (const each of generated.cases) {
      expect(each.d55, each.name).toEqual(d55Classes(each.url))
      expect(typeof each.parse.canParse, each.name).toBe('boolean')
      if (each.parse.canParse) expect(typeof each.parse.origin, each.name).toBe('string')
      else expect(each.parse.origin, each.name).toBeUndefined()
      const roles = [
        ['mcp', each.mcp],
        ['a2a agent', each.a2a.agent],
        ['a2a origins', each.a2a.origins],
        ['a2a endpoint', each.a2a.endpoint],
        ['a2a listed', each.a2a.listed],
      ] as const
      for (const [role, outcome] of roles) {
        if (outcome === null) {
          expect(role, each.name).toBe('a2a listed')
          expect(each.parse.canParse, each.name).toBe(false)
          continue
        }
        const { reference, rust } = outcome
        expect(Array.isArray(reference.sent), `${each.name}: ${role}`).toBe(true)
        if (each.d55.length > 0) {
          expect(rust, `${each.name}: ${role}`).toEqual({ refused: 'config_invalid' })
        } else if (reference.error === undefined) {
          expect(rust, `${each.name}: ${role}`).toEqual({ accepted: true })
        } else if (
          reference.sent.length > 0 &&
          (role === 'mcp' || role === 'a2a agent' || role === 'a2a origins')
        ) {
          // The generator's transport refuses every request: reaching it is the acceptance.
          expect(rust, `${each.name}: ${role}`).toEqual({ accepted: true })
        } else {
          expect(rust, `${each.name}: ${role}`).toEqual({ refused: reference.error.code })
        }
      }
    }
  })

  it('FR-RPP5: given the reference’s verdicts ADR 0027 §5 states, when the fixture is read, then bücher.de has the Punycode origin and is accepted, xn--a.de and %78n--a.de do not parse, ftp://x.org/ parses with origin ftp://x.org that isOrigin accepts, foo://x has the opaque origin null, and D-55 classes each as the ADR says', () => {
    const bucher = byUrl('http://bücher.de/')
    expect(bucher.parse).toEqual({ canParse: true, origin: 'http://xn--bcher-kva.de' })
    expect(bucher.d55).toEqual(['host'])
    expect(bucher.mcp.reference.sent).toEqual(['http://xn--bcher-kva.de/'])
    expect(bucher.mcp.rust).toEqual({ refused: 'config_invalid' })
    expect(byUrl('http://xn--bcher-kva.de/').a2a.listed?.reference.error).toBeUndefined()
    expect(byUrl('http://xn--bcher-kva.de/').a2a.listed?.rust).toEqual({
      refused: 'config_invalid',
    })
    for (const url of ['http://xn--a.de/', 'http://%78n--a.de/']) {
      expect(byUrl(url).parse, url).toEqual({ canParse: false })
      expect(byUrl(url).d55, url).toEqual(['host'])
      expect(byUrl(url).mcp.reference.error?.code, url).toBe('config_invalid')
    }
    const ftp = byUrl('ftp://x.org/')
    expect(ftp.parse).toEqual({ canParse: true, origin: 'ftp://x.org' })
    expect(ftp.d55).toEqual(['scheme'])
    expect(ftp.mcp.rust).toEqual({ refused: 'config_invalid' })
    const entry = byUrl('ftp://x.org')
    expect(entry.a2a.origins.reference.sent.length).toBeGreaterThan(0)
    expect(entry.a2a.origins.rust).toEqual({ refused: 'config_invalid' })
    expect(byUrl('foo://x/').parse).toEqual({ canParse: true, origin: 'null' })
    expect(byUrl('http://[0:0:0:0:0:0:0:1]:8080/mcp').parse.origin).toBe('http://[::1]:8080')
    expect(byUrl('http://0x7f.0.0.1/mcp').parse.origin).toBe('http://127.0.0.1')
    expect(byUrl('https://agent.test:443/a2a').parse.origin).toBe('https://agent.test')
    expect(byUrl('http://%78n--bcher-kva.de/').d55).toEqual(['host'])
    expect(byUrl('ftp://bücher.de/').d55).toEqual(['scheme', 'host'])
    expect(byUrl('https://mcp.example/mcp').d55).toEqual([])
  })

  it('FR-RPP5: given a copy of the fixture with one planted wrong verdict of the reference, one planted wrong Rust verdict and one planted wrong parse, when urlsProblems() judges it again through the reference and generate.ts --check compares a tree holding it, then each fails naming each planted case and its role, and --check also names the stale file', async () => {
    const planted = structuredClone(generated)
    const at = (url: string) => planted.cases.find((each) => each.url === url) as UrlCase
    at('http://xn--a.de/').mcp.reference.error = undefined
    at('http://agent.test:80/a2a').a2a.endpoint.rust = { refused: 'config_invalid' }
    at('http://127.1/mcp').parse.origin = 'http://127.1'
    const problems = await urlsProblems(planted)
    expect([...problems].sort()).toEqual(
      [
        `${URLS}: case "${at('http://127.1/mcp').name}": parse differs from the reference`,
        `${URLS}: case "${at('http://xn--a.de/').name}": mcp differs from the reference`,
        `${URLS}: case "${at('http://agent.test:80/a2a').name}": a2a endpoint differs from the reference`,
      ].sort(),
    )
    expect(files.get(URLS)).toBe(text)
    const copy = mkdtempSync(join(tmpdir(), 'lugos-urls-'))
    try {
      await writeFiles(copy, files)
      expect(await compareFiles(copy, files)).toEqual([])
      writeFileSync(join(copy, URLS), `${JSON.stringify(planted, null, 2)}\n`)
      expect([...(await compareFiles(copy, files))].sort()).toEqual(
        [`${URLS}: stale, it differs from what the reference generates`, ...problems].sort(),
      )
    } finally {
      rmSync(copy, { recursive: true, force: true })
    }
  })
})

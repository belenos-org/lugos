// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// `urls/urls.json` (ADR 0027 §5 and §11, FR-RPP5; M22 T2): the oracle of the Rust protocol ports'
// URL readers, written by the reference's own URL and origin handling. Each case is a string with
// `URL.canParse`'s verdict and, when it parses, its WHATWG origin; then what the reference does
// with it in each role:
//
// - `mcp`: `connectMcp({ url })` (`packages/mcp/src/runtime/connect.ts`);
// - `a2a.agent`: `connectA2a({ url })`, the agent URL (`packages/a2a/src/runtime/connect.ts`,
//   `checkOptions`);
// - `a2a.origins`: `connectA2a({ url: AGENT, origins: [string] })`, the `isOrigin` check;
// - `a2a.endpoint`: the card at `AGENT` declares the string as its JSON-RPC endpoint, no
//   `origins` (`readCard` and `checkOrigin`, `packages/a2a/src/domain/card.ts`);
// - `a2a.listed`: the same, with the string's own origin as the one `origins` entry (`null` when
//   the string does not parse).
//
// The transport of each role is this file's `fetch`: it records each request's URL, serves the
// card in the two endpoint roles and refuses every other request, so that nothing leaves the
// process. `reference` holds the URLs requested (`sent`) and the error the reference threw, if
// any (`name`, `code`, `message`). `rust` is the verdict the Rust ports must give: the
// reference's (`accepted` when the reference reached its transport in the first three roles, or
// connected in the endpoint roles; else `refused` with its code), except for the classes of D-55
// (`d55`, read from the string by `d55Classes`), which they refuse with `config_invalid` in every
// role: a scheme other than `http` or `https`, and a host that is not ASCII or has a label
// beginning `xn--` in any case, after percent-decoding.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { connectA2a } from '@lugos/a2a'
import { LugosError } from '@lugos/core'
import { connectMcp } from '@lugos/mcp'
import { sequentialIds } from '@lugos/testing'
import {
  AGENT_URL,
  agentCard,
  jsonRpcInterface,
} from '../../typescript/packages/a2a/test/support/server.ts'

export const URLS = 'conformance/fixtures/urls/urls.json'

/** The tool's name in the endpoint roles: the test card's own name is no tool name. */
const NAME = 'weather'

const SOURCES = [
  'packages/a2a/src/domain/card.ts',
  'packages/a2a/src/runtime/connect.ts',
  'packages/mcp/src/runtime/connect.ts',
]

type Classes = ('scheme' | 'host')[]
type Failure = { readonly name: string; readonly code: string; readonly message: string }
type Verdict = { readonly accepted: true } | { readonly refused: string }
export type Outcome = {
  readonly reference: { readonly sent: readonly string[]; error?: Failure | undefined }
  rust: Verdict
}
export type UrlCase = {
  readonly name: string
  readonly url: string
  readonly parse: { readonly canParse: boolean; origin?: string }
  readonly d55: Classes
  readonly mcp: Outcome
  readonly a2a: {
    readonly agent: Outcome
    readonly origins: Outcome
    readonly endpoint: Outcome
    readonly listed: Outcome | null
  }
}
export type UrlsFixture = {
  readonly fixture: 'urls'
  readonly version: 1
  readonly pin: string
  readonly sources: readonly string[]
  readonly cases: UrlCase[]
}

/** The cases, `[name, string]`, in the order of ADR 0027 §5 and FR-RPP5. */
const CASES: readonly (readonly [string, string])[] = [
  // Plain URLs, a default port, upper-case schemes and hosts, a userinfo, a missing host.
  ['an https URL', 'https://mcp.example/mcp'],
  ['an http URL with a port', 'http://mcp.example:8080/mcp'],
  ['an https URL with its default port', 'https://agent.test:443/a2a'],
  ['an http URL with its default port', 'http://agent.test:80/a2a'],
  ['an upper-case scheme and host', 'HTTP://AGENT.TEST/a2a'],
  ['an upper-case https scheme', 'HTTPS://mcp.example/mcp'],
  ['a query and a fragment', 'https://mcp.example/mcp?x=1#part'],
  ['a userinfo', 'https://user:secret@agent.test/a2a'],
  ['a user without a password', 'https://user@mcp.example/mcp'],
  ['a missing host', 'https://'],
  ['a missing host and a port', 'https://:443/mcp'],
  ['three slashes', 'https:///mcp'],
  ['no slashes', 'https:mcp.example/mcp'],
  ['no scheme', 'mcp.example/mcp'],
  ['a path alone', '/mcp'],
  ['an empty string', ''],
  ['a space in the host', 'https://mcp exa.mple/mcp'],
  ['a tab in the host', 'https://mcp.exa\tmple/mcp'],
  ['a percent-encoded name', 'https://mcp.ex%61mple/mcp'],
  ['a name with a trailing dot', 'http://agent.test./a2a'],
  ['another host', 'https://other.test/a2a'],
  ['the agent on another port', 'http://agent.test:8080/a2a'],
  ['the agent over https', 'https://agent.test/a2a'],
  // IPv6 addresses, long and compressed; one ending in an IPv4 address; invalid ones.
  ['an IPv6 address, long', 'http://[0:0:0:0:0:0:0:1]:8080/mcp'],
  ['an IPv6 address, compressed', 'http://[::1]:8080/mcp'],
  ['an IPv6 address, upper case', 'http://[2001:DB8::1]/mcp'],
  ['an IPv6 address with two zero runs', 'http://[2001:db8:0:0:1:0:0:1]/mcp'],
  ['an IPv6 address ending in IPv4', 'http://[::ffff:192.0.2.1]/mcp'],
  ['an IPv6 address with two ::', 'http://[1::2::3]/mcp'],
  ['an IPv6 address with a zone', 'http://[::1%25eth0]/mcp'],
  // Added in M22 T9 (judgment S2): digits after the bracket without the port's colon.
  ['an IPv6 address and a port without its colon', 'http://[::1]80/mcp'],
  ['an https IPv6 address and digits without a colon', 'https://[::1]443/a.png'],
  // IPv4 addresses in hexadecimal, octal, decimal and short forms; invalid ones.
  ['an IPv4 address', 'http://127.0.0.1/mcp'],
  ['an IPv4 address in hexadecimal parts', 'http://0x7f.0.0.1/mcp'],
  ['an IPv4 address as one hexadecimal number', 'http://0x7f000001/mcp'],
  ['an IPv4 address in octal parts', 'http://0177.0.0.1/mcp'],
  ['an IPv4 address as one decimal number', 'http://2130706433/mcp'],
  ['an IPv4 address in two parts', 'http://127.1/mcp'],
  ['an IPv4 address in three parts', 'http://127.0.1/mcp'],
  ['an IPv4 address with a part above 255', 'http://1.2.3.256/mcp'],
  ['an IPv4 address with five parts', 'http://1.2.3.4.5/mcp'],
  // Paths, queries and fragments as WHATWG serialises them (M22 T9, judgment S3): dot segments
  // removed, and the code points each part's percent-encode set holds encoded.
  ['a dot-dot segment', 'https://agent.test/a/../'],
  ['dot segments in the path', 'https://mcp.example/a/./b/../mcp'],
  ['percent-encoded dot segments', 'https://mcp.example/a/%2e%2E/mcp'],
  ['a trailing dot segment', 'https://mcp.example/./mcp/.'],
  ['a space in the path', 'https://mcp.example/my mcp'],
  ['code points the path encodes', 'https://mcp.example/a"<>`{}^|\\x/é'],
  ['a delete in the path', 'https://mcp.example/a\x7fb'],
  ['code points the query and fragment encode', 'https://mcp.example/p?q=a b"<>\'`{}é#f g"<>`{}é'],
  ['code points the userinfo encodes', 'https://us er:p@ss:w@agent.test/a2a'],
  ['more code points the userinfo encodes', 'https://é{|}:x;=[]^@agent.test/a2a'],
  // Internationalised hosts (D-55, class 1).
  ['a non-ASCII host', 'http://bücher.de/'],
  ['a percent-encoded non-ASCII host', 'http://b%C3%BCcher.de/'],
  ['a full-width host', 'http://ｅｘａｍｐｌｅ.com/'],
  ['a valid Punycode host', 'http://xn--bcher-kva.de/'],
  ['a valid Punycode host, upper case', 'http://XN--BCHER-KVA.de/'],
  ['an invalid Punycode host', 'http://xn--a.de/'],
  ['an invalid Punycode label, percent-encoded', 'http://%78n--a.de/'],
  ['a valid Punycode label, percent-encoded', 'http://%78n--bcher-kva.de/'],
  ['a byte that is not UTF-8 in the host', 'https://ex%FFample.test/mcp'],
  // Other schemes (D-55, class 2), and origins written as strings.
  ['an ftp URL', 'ftp://x.org/'],
  ['an ftp origin', 'ftp://x.org'],
  ['an ftp URL on a non-ASCII host', 'ftp://bücher.de/'],
  ['a ws URL', 'ws://agent.test/a2a'],
  ['a scheme with an opaque origin', 'foo://x/'],
  ['a file URL', 'file:///etc/hosts'],
  ['a data URL', 'data:text/plain,hi'],
  ['an origin', 'https://agent.test'],
  ['an http origin', 'http://agent.test'],
  ['an origin with a path', 'https://agent.test/'],
  ['an origin in upper case', 'https://AGENT.test'],
  ['an origin with its default port', 'https://agent.test:443'],
  ['an origin with a port', 'https://agent.test:8443'],
  ['an IPv6 origin, compressed', 'http://[::1]'],
  ['an IPv6 origin, long', 'http://[0:0:0:0:0:0:0:1]'],
  ['an IPv4 origin in two parts', 'http://127.1'],
  ['the opaque origin', 'null'],
]

/** A string's bytes after percent-decoding, each `%XX` one byte and any other code point UTF-8. */
function percentDecoded(text: string): Uint8Array {
  const bytes: number[] = []
  for (let index = 0; index < text.length; ) {
    const percent = /^%[0-9A-Fa-f]{2}/.exec(text.slice(index))?.[0]
    if (percent !== undefined) {
      bytes.push(Number.parseInt(percent.slice(1), 16))
      index += 3
      continue
    }
    const point = text.codePointAt(index) ?? 0
    const char = String.fromCodePoint(point)
    bytes.push(...new TextEncoder().encode(char))
    index += char.length
  }
  return Uint8Array.from(bytes)
}

/**
 * D-55's classes for a string (ADR 0027 §5 and §11), read from the string itself rather than from
 * the reference's parse, as a reader without UTS 46 reads it: `scheme` when it has a scheme other
 * than `http` or `https`; `host` when its host (after the scheme and any slashes, up to the path,
 * query or fragment, after the userinfo and without the port, with tabs and newlines removed) is
 * not ASCII after percent-decoding, or has a label beginning `xn--` in any case.
 */
export function d55Classes(url: string): Classes {
  const classes: Classes = []
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):(.*)$/s.exec(url.replace(/[\t\n\r]/g, ''))
  if (scheme === null) return classes
  const [, name = '', rest = ''] = scheme
  if (!['http', 'https'].includes(name.toLowerCase())) classes.push('scheme')
  const authority = rest.replace(/^[/\\]*/, '').split(/[/\\?#]/)[0] ?? ''
  const hostAndPort = authority.slice(authority.lastIndexOf('@') + 1)
  const host = hostAndPort.startsWith('[')
    ? hostAndPort.slice(0, hostAndPort.indexOf(']') + 1)
    : (hostAndPort.split(':')[0] ?? '')
  const bytes = percentDecoded(host)
  const decoded = new TextDecoder('latin1').decode(bytes).toLowerCase()
  if (bytes.some((byte) => byte > 0x7f) || decoded.split('.').some((l) => l.startsWith('xn--'))) {
    classes.push('host')
  }
  return classes
}

/** What `URL.canParse` says of the string, with its origin when it parses. */
function parsed(url: string): UrlCase['parse'] {
  return URL.canParse(url) ? { canParse: true, origin: new URL(url).origin } : { canParse: false }
}

/** A failure as the reference threw it; anything but a lugos error is a generator bug. */
function failure(error: unknown, label: string): Failure {
  if (!(error instanceof LugosError)) {
    throw new Error(`urls: ${label}: the reference threw ${String(error)}, not a lugos error`)
  }
  return { name: error.name, code: error.code, message: error.message }
}

const requested = (input: string | URL | Request) =>
  input instanceof Request ? input.url : String(input)

/**
 * The reference's outcome for `connect`, through a transport that records each URL and serves
 * the card whose endpoint is `endpoint` (when given), refusing every other request.
 */
async function outcome(
  label: string,
  connect: (fetch: (input: string | URL | Request) => Promise<Response>) => Promise<unknown>,
  endpoint?: string,
): Promise<Outcome['reference']> {
  const sent: string[] = []
  const fetch = async (input: string | URL | Request) => {
    sent.push(requested(input))
    if (endpoint === undefined) throw new TypeError('the URL fixture sends nothing')
    const card = agentCard({ supportedInterfaces: [jsonRpcInterface(endpoint)] })
    return Response.json(card)
  }
  try {
    await connect(fetch)
    return { sent }
  } catch (error) {
    return { sent, error: failure(error, label) }
  }
}

/** The Rust ports' verdict: the reference's, or `config_invalid` for a D-55 class. */
function rustVerdict(reference: Outcome['reference'], classes: Classes, reached: boolean): Verdict {
  if (classes.length > 0) return { refused: 'config_invalid' }
  if (reference.error === undefined || reached) return { accepted: true }
  return { refused: reference.error.code }
}

/** One case, judged by the reference. */
async function judged(name: string, url: string): Promise<UrlCase> {
  const parse = parsed(url)
  const d55 = d55Classes(url)
  const host = parse.canParse ? new URL(url).hostname : ''
  // D-55's reading of the string must find every Punycode host and every other scheme the
  // reference's parse finds.
  if (host.split('.').some((label) => label.startsWith('xn--')) && !d55.includes('host')) {
    throw new Error(`urls: ${name}: the reference reads the host ${host}, but D-55 does not`)
  }
  if (parse.canParse && !/^https?:$/.test(new URL(url).protocol) && !d55.includes('scheme')) {
    throw new Error(`urls: ${name}: the reference reads another scheme, but D-55 does not`)
  }
  const role = async (
    label: string,
    connect: Parameters<typeof outcome>[1],
    endpoint?: string,
  ): Promise<Outcome> => {
    const reference = await outcome(`${name}: ${label}`, connect, endpoint)
    // Reaching the transport is the acceptance in the roles whose transport refuses everything.
    const reached = endpoint === undefined && reference.sent.length > 0
    return { reference, rust: rustVerdict(reference, d55, reached) }
  }
  const ids = () => sequentialIds('urls-')
  const mcp = await role('mcp', (fetch) => connectMcp({ url, fetch, ids: ids() }))
  const agent = await role('a2a agent', (fetch) => connectA2a({ url, fetch }))
  const origins = await role('a2a origins', (fetch) =>
    connectA2a({ url: AGENT_URL, fetch, origins: [url] }),
  )
  const endpoint = await role(
    'a2a endpoint',
    (fetch) => connectA2a({ url: AGENT_URL, fetch, name: NAME }),
    url,
  )
  const listed =
    parse.origin === undefined
      ? null
      : await role(
          'a2a listed',
          (fetch) =>
            connectA2a({ url: AGENT_URL, fetch, name: NAME, origins: [parse.origin ?? ''] }),
          url,
        )
  return { name, url, parse, d55, mcp, a2a: { agent, origins, endpoint, listed } }
}

/** The fixture file. */
export async function urlsFile(pin: string): Promise<UrlsFixture> {
  const cases: UrlCase[] = []
  for (const [name, url] of CASES) cases.push(await judged(name, url))
  return { fixture: 'urls', version: 1, pin, sources: SOURCES, cases }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/**
 * The problems of a URL fixture, each naming its case and role: every case judged again by the
 * reference and D-55, a case the generator does not write, and one it writes that is missing.
 */
export async function urlsProblems(fixture: UrlsFixture): Promise<string[]> {
  const problems: string[] = []
  const given = new Map(fixture.cases.map((each) => [each.name, each]))
  for (const [name, url] of CASES) {
    const found = given.get(name)
    const where = `${URLS}: case "${name}"`
    if (found === undefined) {
      problems.push(`${where}: missing`)
      continue
    }
    const expected = await judged(name, url)
    const parts: readonly (readonly [string, unknown, unknown])[] = [
      ['url', found.url, expected.url],
      ['parse', found.parse, expected.parse],
      ['d55', found.d55, expected.d55],
      ['mcp', found.mcp, expected.mcp],
      ['a2a agent', found.a2a?.agent, expected.a2a.agent],
      ['a2a origins', found.a2a?.origins, expected.a2a.origins],
      ['a2a endpoint', found.a2a?.endpoint, expected.a2a.endpoint],
      ['a2a listed', found.a2a?.listed, expected.a2a.listed],
    ]
    for (const [part, actual, wanted] of parts) {
      if (!same(actual, wanted)) problems.push(`${where}: ${part} differs from the reference`)
    }
  }
  const known = new Set(CASES.map(([name]) => name))
  for (const name of given.keys()) {
    if (!known.has(name)) problems.push(`${URLS}: case "${name}": not written by the reference`)
  }
  return problems
}

/** The problems of the URL fixture under `root`, when it is there (`--check` names it when not). */
export async function urlsDiskProblems(root: string): Promise<string[]> {
  const text = await readFile(join(root, URLS), 'utf8').catch(() => undefined)
  if (text === undefined) return []
  try {
    return await urlsProblems(JSON.parse(text))
  } catch (error) {
    return [`${URLS}: unreadable: ${error instanceof Error ? error.message : String(error)}`]
  }
}

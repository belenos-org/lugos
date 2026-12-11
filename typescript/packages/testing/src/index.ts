// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Deterministic test helpers (ADR 0002, section 9): record/replay of HTTP exchanges as JSON
// cassettes, which returns a fetch function and never patches the global one, and a scripted
// model, a fixed clock and sequential ids.
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Clock, IdGen, ModelPort, ModelRequest, ModelStreamPart } from '@lugos/core'

/** The shape of `fetch` that recordReplay accepts and returns. */
export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export type RecordReplayOptions = {
  /** Folder of cassette files, one JSON file per exchange. */
  readonly dir: string
  readonly mode: 'replay' | 'record'
  /** Record mode only: the fetch that reaches the real service. Defaults to the global fetch. */
  readonly fetch?: Fetch
  /**
   * More header names to redact, case-insensitive, in recorded requests and responses, besides
   * `authorization`, `api-key`, `x-api-key`, token and cookie headers.
   */
  readonly redactHeaders?: readonly string[]
}

/**
 * One part of a recorded multipart body: a text field, or a file kept as its size and SHA-256
 * digest, in hexadecimal groups of eight, rather than its bytes.
 */
export type CassetteFormField =
  | { readonly name: string; readonly value: string }
  | {
      readonly name: string
      readonly filename: string
      readonly type: string
      readonly size: number
      readonly sha256: string
    }

/** A request body: text, or a multipart form as its parts in order, without its boundary. */
export type CassetteBody = string | { readonly multipart: readonly CassetteFormField[] }

/** One recorded exchange, as written to `<dir>/<nnn>-<method>-<path>.json`. */
export type Cassette = {
  readonly request: {
    readonly method: string
    readonly url: string
    readonly headers: Readonly<Record<string, string>>
    readonly body: CassetteBody
  }
  readonly response: {
    readonly status: number
    readonly headers: Readonly<Record<string, string>>
    readonly body: string
  }
}

const REDACTED = '[REDACTED]'
const KEY_LIKE = [
  /\bBearer\s+[\w.~+/=-]{8,}/,
  /\bsk-[\w-]{16,}/,
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/,
  /\b[0-9a-f]{32,}\b/,
  /(?<![\w+-])(?=[\w+-]*\d)(?=[\w+-]*[a-z])[\w+-]{40,}={0,2}/,
]
  .map((pattern) => pattern.source)
  .join('|')
// A URL's userinfo, and the value of a well-known key parameter of its query, whatever its length.
const USERINFO = /^([a-z][a-z\d+.-]*:\/\/)[^/?#]*@/i
const KEY_PARAMETER = /([?&](?:key|api_key|api-key|access_token|token)=)[^&#]+/gi
const SECRET_HEADER = /authorization|api-key|auth-token|cookie/i
const UNREPLAYABLE_HEADER = /^(?:content-encoding|content-length|transfer-encoding)$/i

/** The key-like strings in `text`: bearer tokens, `sk-` keys, UUID-shaped keys, long hex or base64. */
export function findKeyLike(text: string): string[] {
  return [...(text.match(new RegExp(KEY_LIKE, 'gi')) ?? [])]
}

const redact = (text: string) => text.replace(new RegExp(KEY_LIKE, 'gi'), REDACTED)
const redactURL = (url: string) =>
  redact(url.replace(USERINFO, `$1${REDACTED}@`).replace(KEY_PARAMETER, `$1${REDACTED}`))

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
const sorted = (_key: string, value: unknown) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => byName(a, b)))
    : value

/**
 * The text two bodies match on. JSON compares with sorted keys and no whitespace, other text as
 * is, and a multipart form by its parts, sorted by name, each with its keys sorted.
 */
function normalize(body: CassetteBody): string {
  if (typeof body !== 'string') {
    const parts = [...body.multipart].sort((a, b) => byName(a.name, b.name))
    return `multipart ${JSON.stringify(parts, sorted)}`
  }
  try {
    return JSON.stringify(JSON.parse(body), sorted)
  } catch {
    return body
  }
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function indexOf(bytes: Uint8Array, needle: Uint8Array, from: number): number {
  for (let at = from; at <= bytes.length - needle.length; at++) {
    if (needle.every((byte, offset) => bytes[at + offset] === byte)) return at
  }
  return -1
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes.slice()))
  const hex = [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  // Groups of eight keep the digest apart from the long hex strings the secret scan looks for.
  return (hex.match(/.{8}/g) ?? []).join(' ')
}

/**
 * The parts of a multipart/form-data body, read from its bytes so that each part keeps the
 * media type it was sent with; undefined for any other body, or a malformed one.
 */
async function multipart(request: Request): Promise<CassetteFormField[] | undefined> {
  const type = request.headers.get('content-type') ?? ''
  const boundary = /^multipart\/form-data\s*;.*\bboundary="?([^";]+)"?/i.exec(type)?.[1]
  if (boundary === undefined) return undefined
  const body = new Uint8Array(await request.clone().arrayBuffer())
  // A leading CRLF lets the first boundary match the same delimiter as the others.
  const bytes = new Uint8Array(body.length + 2)
  bytes.set([13, 10])
  bytes.set(body, 2)
  const delimiter = encoder.encode(`\r\n--${boundary}`)
  const blank = encoder.encode('\r\n\r\n')
  const fields: CassetteFormField[] = []
  let at = indexOf(bytes, delimiter, 0)
  while (at !== -1) {
    const start = at + delimiter.length
    if (bytes[start] === 45 && bytes[start + 1] === 45) return fields
    const end = indexOf(bytes, delimiter, start)
    const split = indexOf(bytes, blank, start)
    if (end === -1 || split === -1 || split > end) return undefined
    const head = decoder.decode(bytes.subarray(start, split))
    const content = bytes.subarray(split + blank.length, end)
    const name = /\bname="([^"]*)"/i.exec(head)?.[1] ?? ''
    const filename = /\bfilename="([^"]*)"/i.exec(head)?.[1]
    fields.push(
      filename === undefined
        ? { name, value: redact(decoder.decode(content)) }
        : {
            name,
            filename: redact(filename),
            type: /^content-type:\s*(.*?)\s*$/im.exec(head)?.[1] ?? '',
            size: content.length,
            sha256: await sha256(content),
          },
    )
    at = end
  }
  return undefined
}

function headersOf(
  headers: Headers,
  skip: RegExp,
  secret: ReadonlySet<string>,
): Record<string, string> {
  const result: Record<string, string> = {}
  headers.forEach((value, name) => {
    if (skip.test(name)) return
    result[name] = SECRET_HEADER.test(name) || secret.has(name) ? REDACTED : redact(value)
  })
  return result
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

function formField(value: unknown): CassetteFormField | undefined {
  if (!isRecord(value) || typeof value.name !== 'string') return undefined
  if (typeof value.value === 'string') return { name: value.name, value: value.value }
  const { name, filename, type, size, sha256 } = value
  return typeof filename === 'string' &&
    typeof type === 'string' &&
    typeof size === 'number' &&
    typeof sha256 === 'string'
    ? { name, filename, type, size, sha256 }
    : undefined
}

function cassetteBody(value: unknown): CassetteBody | undefined {
  if (typeof value === 'string') return value
  if (!isRecord(value) || !Array.isArray(value.multipart)) return undefined
  const fields = value.multipart.map(formField)
  const valid = fields.filter((field) => field !== undefined)
  return valid.length === fields.length ? { multipart: valid } : undefined
}

function parseCassette(path: string, text: string): Cassette {
  const value: unknown = JSON.parse(text)
  const body = isRecord(value) && isRecord(value.request) ? cassetteBody(value.request.body) : ''
  if (
    !isRecord(value) ||
    !isRecord(value.request) ||
    !isRecord(value.response) ||
    typeof value.request.method !== 'string' ||
    typeof value.request.url !== 'string' ||
    body === undefined ||
    typeof value.response.status !== 'number' ||
    typeof value.response.body !== 'string'
  ) {
    throw new Error(`recordReplay: ${path} is not a cassette`)
  }
  const strings = (headers: unknown) =>
    Object.fromEntries(
      Object.entries(isRecord(headers) ? headers : {}).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    )
  return {
    request: {
      method: value.request.method,
      url: value.request.url,
      headers: {},
      body,
    },
    response: {
      status: value.response.status,
      headers: strings(value.response.headers),
      body: value.response.body,
    },
  }
}

async function loadCassettes(dir: string): Promise<Cassette[]> {
  const names = await readdir(dir).catch((): string[] => [])
  const files = names.filter((name) => name.endsWith('.json')).sort()
  return Promise.all(
    files.map(async (name) =>
      parseCassette(join(dir, name), await readFile(join(dir, name), 'utf8')),
    ),
  )
}

const replayed = ({ status, headers, body }: Cassette['response']) =>
  new Response(body === '' ? null : body, { status, headers })

/**
 * Returns a fetch function backed by cassettes in `dir`. Replay serves the first unused cassette
 * whose method, URL and normalized body match, and rejects when none does. A multipart body
 * matches part by part, whatever its boundary, and a file part by its name, media type, size
 * and SHA-256 digest; its bytes are never written. Record calls
 * `options.fetch` and writes each exchange, with secret headers (and `options.redactHeaders`)
 * and key-like values redacted, in requests and responses.
 */
export function recordReplay(options: RecordReplayOptions): Fetch {
  const { dir, mode } = options
  const secret = new Set(options.redactHeaders?.map((name) => name.toLowerCase()))
  let loaded: Promise<Cassette[]> | undefined
  const used = new Set<Cassette>()
  let count = 0

  return async (input, init) => {
    init?.signal?.throwIfAborted()
    if (input instanceof Request) input.signal.throwIfAborted()
    const request = new Request(input, init)
    const method = request.method
    const url = redactURL(request.url)
    const form = await multipart(request)
    const body: CassetteBody = form
      ? { multipart: form }
      : redact(normalize(await request.clone().text()))
    const key = redact(normalize(body))

    if (mode === 'replay') {
      loaded ??= loadCassettes(dir)
      const match = (await loaded).find(
        (cassette) =>
          !used.has(cassette) &&
          cassette.request.method === method &&
          redactURL(cassette.request.url) === url &&
          redact(normalize(cassette.request.body)) === key,
      )
      if (!match) throw new Error(`recordReplay: no cassette in ${dir} matches ${method} ${url}`)
      used.add(match)
      return replayed(match.response)
    }

    const name = `${String(++count).padStart(3, '0')}-${method}${new URL(request.url).pathname}`
    const upstream = await (options.fetch ?? globalThis.fetch)(request)
    const text = await upstream.text()
    const cassette: Cassette = {
      request: {
        method,
        url,
        headers: headersOf(request.headers, /^$/, secret),
        body,
      },
      response: {
        status: upstream.status,
        headers: headersOf(upstream.headers, UNREPLAYABLE_HEADER, secret),
        body: redact(text),
      },
    }
    await mkdir(dir, { recursive: true })
    const file = `${name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/-$/, '')}.json`
    await writeFile(join(dir, file), `${JSON.stringify(cassette, null, 2)}\n`)
    return replayed({ ...cassette.response, body: text })
  }
}

/** One scripted reply: the parts a single model call yields, in order. */
export type Turn = readonly ModelStreamPart[]

/** A scripted `ModelPort` that also exposes every request it received, in order. */
export type FakeModel = ModelPort & { readonly requests: readonly ModelRequest[] }

async function* replayTurn(turn: Turn, signal: AbortSignal): AsyncGenerator<ModelStreamPart> {
  for (const part of turn) {
    signal.throwIfAborted()
    yield part
  }
}

/**
 * A model port that answers each model call with the next turn of `script`, as given: it neither
 * validates nor repairs a turn. A model call past the script throws synchronously. Once the
 * request's signal is aborted, iteration rejects with `signal.reason`, unwrapped, and yields
 * nothing more. `id` defaults to `fake:model`.
 */
export function fakeModel(
  script: readonly Turn[],
  options: { readonly id?: string } = {},
): FakeModel {
  const requests: ModelRequest[] = []
  return {
    id: options.id ?? 'fake:model',
    requests,
    stream(request) {
      requests.push(request)
      const turn = script[requests.length - 1]
      if (turn === undefined) {
        throw new Error(
          `fakeModel: model call ${requests.length} has no scripted turn (the script has ${script.length})`,
        )
      }
      return replayTurn(turn, request.signal)
    },
  }
}

/** A clock whose `now()` returns `start`, then advances by `step` milliseconds on each call. */
export function fixedClock(start: number, step = 0): Clock {
  let next = start
  return {
    now() {
      const now = next
      next += step
      return now
    },
  }
}

/** Ids `<prefix>1`, `<prefix>2`, and so on; `prefix` defaults to `id-`. */
export function sequentialIds(prefix = 'id-'): IdGen {
  let count = 0
  return { next: () => `${prefix}${++count}` }
}

export { memoryConversationStore } from './conversations.ts'
export type {
  LifecycleShape,
  ListQueryShape,
  ManagedConversationStoreShape,
  PruneQueryShape,
  ScopeShape,
  SummaryShape,
} from './managed.ts'
export { memoryPromptSource, type PromptEntry, type PromptSourceShape } from './prompts.ts'
export { type SeededRandom, seededRandom } from './random.ts'
export { hashEmbedder, type ListableVectorPortShape, memoryVectorPort } from './vectors.ts'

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
}

/** One recorded exchange, as written to `<dir>/<nnn>-<method>-<path>.json`. */
export type Cassette = {
  readonly request: {
    readonly method: string
    readonly url: string
    readonly headers: Readonly<Record<string, string>>
    readonly body: string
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
const SECRET_HEADER = /authorization|api-key|auth-token|cookie/i
const UNREPLAYABLE_HEADER = /^(?:content-encoding|content-length|transfer-encoding)$/i

/** The key-like strings in `text`: bearer tokens, `sk-` keys, UUID-shaped keys, long hex or base64. */
export function findKeyLike(text: string): string[] {
  return [...(text.match(new RegExp(KEY_LIKE, 'gi')) ?? [])]
}

const redact = (text: string) => text.replace(new RegExp(KEY_LIKE, 'gi'), REDACTED)

/** JSON bodies compare with sorted keys and no whitespace; other bodies compare as text. */
function normalize(body: string): string {
  const sorted = (_key: string, value: unknown) =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : value
  try {
    return JSON.stringify(JSON.parse(body), sorted)
  } catch {
    return body
  }
}

function headersOf(headers: Headers, skip: RegExp): Record<string, string> {
  const result: Record<string, string> = {}
  headers.forEach((value, name) => {
    if (skip.test(name)) return
    result[name] = SECRET_HEADER.test(name) ? REDACTED : redact(value)
  })
  return result
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

function parseCassette(path: string, text: string): Cassette {
  const value: unknown = JSON.parse(text)
  if (
    !isRecord(value) ||
    !isRecord(value.request) ||
    !isRecord(value.response) ||
    typeof value.request.method !== 'string' ||
    typeof value.request.url !== 'string' ||
    typeof value.request.body !== 'string' ||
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
      body: value.request.body,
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
 * whose method, URL and normalized body match, and rejects when none does. Record calls
 * `options.fetch` and writes each exchange, with secret headers and key-like values redacted.
 */
export function recordReplay(options: RecordReplayOptions): Fetch {
  const { dir, mode } = options
  let loaded: Promise<Cassette[]> | undefined
  const used = new Set<Cassette>()
  let count = 0

  return async (input, init) => {
    init?.signal?.throwIfAborted()
    if (input instanceof Request) input.signal.throwIfAborted()
    const request = new Request(input, init)
    const method = request.method
    const url = redact(request.url)
    const body = redact(normalize(await request.clone().text()))

    if (mode === 'replay') {
      loaded ??= loadCassettes(dir)
      const match = (await loaded).find(
        (cassette) =>
          !used.has(cassette) &&
          cassette.request.method === method &&
          redact(cassette.request.url) === url &&
          redact(normalize(cassette.request.body)) === body,
      )
      if (!match) throw new Error(`recordReplay: no cassette in ${dir} matches ${method} ${url}`)
      used.add(match)
      return replayed(match.response)
    }

    const name = `${String(++count).padStart(3, '0')}-${method}${new URL(request.url).pathname}`
    const upstream = await (options.fetch ?? globalThis.fetch)(request)
    const text = await upstream.text()
    const cassette: Cassette = {
      request: { method, url, headers: headersOf(request.headers, /^$/), body },
      response: {
        status: upstream.status,
        headers: headersOf(upstream.headers, UNREPLAYABLE_HEADER),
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

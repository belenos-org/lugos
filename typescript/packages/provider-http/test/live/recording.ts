// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// What the M8 live sessions share: a fetch that records each case's real exchanges as cassettes
// (recordReplay in record mode) and keeps, per exchange, the path, the status, a few named
// request fields and the response body; observations written to observations.json; and the
// check that no file holds a secret. Never imported by a default suite.
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type Fetch, recordReplay } from '@lugos/testing'

/** What one real exchange showed, without any header value or credential. */
export type Exchange = {
  readonly path: string
  readonly status: number
  readonly sent: Readonly<Record<string, unknown>>
  readonly body: string
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

/** The `data` fields of an event-stream body, parsed; lines that are not JSON are skipped. */
export function eventsOf(body: string): Record<string, unknown>[] {
  return body.split('\n').flatMap((line) => {
    if (!line.startsWith('data: ')) return []
    try {
      const value: unknown = JSON.parse(line.slice(6))
      return isRecord(value) ? [value] : []
    } catch {
      return []
    }
  })
}

/**
 * A session writing under `dir`. `fields` names the request fields kept in each exchange's
 * `sent`; `kinds` reads the kinds of a request's items, never their text.
 */
export function liveSession(
  dir: string,
  fields: readonly string[],
  kinds: (body: Record<string, unknown>) => unknown,
) {
  const observations: Record<string, unknown> = {}
  const exchanges = new Map<string, Exchange[]>()
  let current = ''
  let recorder: Fetch | undefined

  const sentOf = (text: string): Record<string, unknown> => {
    let value: unknown
    try {
      value = JSON.parse(text)
    } catch {
      return {}
    }
    if (!isRecord(value)) return {}
    const kept = Object.fromEntries(
      fields.filter((name) => name in value).map((n) => [n, value[n]]),
    )
    return { ...kept, kinds: kinds(value) }
  }

  const observing: Fetch = async (input, init) => {
    const request = new Request(input, init)
    const sent = sentOf(await request.clone().text())
    const response = await globalThis.fetch(request)
    const list = exchanges.get(current) ?? []
    list.push({
      path: new URL(request.url).pathname,
      status: response.status,
      sent,
      body: await response.clone().text(),
    })
    exchanges.set(current, list)
    return response
  }

  return {
    exchanges: (name: string): readonly Exchange[] => exchanges.get(name) ?? [],
    /** The fetch the providers use: it records into the current case. */
    fetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
      if (recorder === undefined) throw new Error('live: no case is recording')
      return recorder(input, init)
    },
    /** Starts a case: clears its cassette folder and records every exchange into it. */
    async start(name: string): Promise<void> {
      const folder = join(dir, name)
      await rm(folder, { recursive: true, force: true })
      current = name
      // Account identifiers are not secrets, but have no place in a public cassette.
      recorder = recordReplay({
        dir: folder,
        mode: 'record',
        fetch: observing,
        redactHeaders: ['anthropic-workspace-id'],
      })
    },
    /** Logs and keeps one observation, with each exchange's path, status and sent fields. */
    observe(name: string, value: Record<string, unknown>): void {
      const entry = {
        ...value,
        exchanges: this.exchanges(name).map(({ path, status, sent }) => ({ path, status, sent })),
      }
      observations[name] = entry
      console.log(`[live] ${name}: ${JSON.stringify(entry, null, 2)}`)
    },
    /** Writes observations.json beside the cassettes. */
    async write(): Promise<void> {
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'observations.json'), `${JSON.stringify(observations, null, 2)}\n`)
      console.log(`[live] cassettes and observations.json written under ${dir}`)
    },
    /** The files under `dir` that hold one of `secrets`, by name only. */
    async leaks(secrets: readonly string[]): Promise<string[]> {
      const found: string[] = []
      for (const file of await filesUnder(dir)) {
        const text = await readFile(file, 'utf8')
        if (secrets.some((secret) => secret !== '' && text.includes(secret))) {
          found.push(file.slice(dir.length + 1))
        }
      }
      return found
    },
  }
}

async function filesUnder(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  const nested = await Promise.all(
    entries.map((entry) =>
      entry.isDirectory()
        ? filesUnder(join(directory, entry.name))
        : Promise.resolve([join(directory, entry.name)]),
    ),
  )
  return nested.flat()
}

/** The first error body of a case's exchanges, cut to 500 characters. */
export const refusalOf = (exchanges: readonly Exchange[]) =>
  exchanges.find(({ status }) => status >= 400)?.body.slice(0, 500)

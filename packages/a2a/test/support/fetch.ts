// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The `fetch` every A2A test passes to `connectA2a` (M7 specification, criteria preamble): it
// records each raw `Request`, calls a handler in process, honours the `Request`'s signal, and
// refuses any JSON-RPC method other than `SendMessage`, so that every A2A test enforces ACTS
// CLIENT-CAP-001. It never touches the global `fetch`.
import { type Handler, isRecord, type JsonObject } from './server.ts'

/** The shape of `fetch` that `connectA2a` takes. */
export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

/** One raw request the client sent, as the test `fetch` received it. */
export type Recorded = {
  /** The raw request; its body was read from a clone, so it is still unread. */
  readonly request: Request
  readonly url: URL
  readonly method: string
  readonly headers: Headers
  /** The parsed JSON body of a `POST`, else `undefined`. */
  readonly body: unknown
  /** The JSON-RPC method of a `POST`, when its body names one. */
  readonly rpcMethod: string | undefined
  /** The JSON-RPC `params` of a `POST`, `{}` when absent. */
  readonly params: JsonObject
}

/** The test `fetch`, with what it recorded and what it refused. */
export type TestFetch = {
  readonly fetch: Fetch
  readonly requests: Recorded[]
  /** The JSON-RPC methods other than `SendMessage` the client tried to send (CLIENT-CAP-001). */
  readonly refused: string[]
}

/** The only JSON-RPC method lugos sends (ADR 0011, section 11). */
export const SEND_MESSAGE = 'SendMessage'

const aborted = (signal: AbortSignal): Promise<never> =>
  new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason)
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })

/** A `fetch` that records each request and answers it with `handler`. */
export function testFetch(handler: Handler): TestFetch {
  const requests: Recorded[] = []
  const refused: string[] = []
  const fetch: Fetch = async (input, init) => {
    const request = new Request(input, init)
    const text = request.method === 'POST' ? await request.clone().text() : ''
    const body: unknown = text === '' ? undefined : JSON.parse(text)
    const rpcMethod = isRecord(body) && typeof body.method === 'string' ? body.method : undefined
    const params = isRecord(body) && isRecord(body.params) ? body.params : {}
    requests.push({
      request,
      url: new URL(request.url),
      method: request.method,
      headers: request.headers,
      body,
      rpcMethod,
      params,
    })
    if (request.signal.aborted) throw request.signal.reason
    if (request.method === 'POST' && rpcMethod !== SEND_MESSAGE) {
      refused.push(rpcMethod ?? '(no method)')
      throw new Error(`the test fetch refuses ${rpcMethod ?? 'a body without a method'}`)
    }
    return Promise.race([handler(request.clone()), aborted(request.signal)])
  }
  return { fetch, requests, refused }
}

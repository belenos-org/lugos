// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// One exchange of a recorded `fetch` (ADR 0024, section 7): the request a client sent (method,
// URL, every header by lower-case name in name order, the body as canonical JSON) and the answer
// it got (status, content type, body text), in the order the requests were sent. The MCP and A2A
// fixtures hold their exchanges in this form.
import { canonicalize } from '../canonical.ts'

/** The shape of `fetch` the reference's clients take. */
export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export type Pairs = readonly (readonly [string, string])[]

/** One request and the answer it got; `response` is null when the request was aborted. */
export type Exchange = {
  readonly request: {
    readonly method: string
    readonly url: string
    readonly headers: Pairs
    readonly body: string | null
  }
  readonly response: {
    readonly status: number
    readonly contentType: string | null
    readonly body: string
  } | null
  /** The hand-written wire answer of the reference's test, when the SDK server did not answer. */
  readonly wire?: string
}

/** A `fetch` that records each exchange of `inner`, in the order the requests were sent. */
export function recording(
  inner: Fetch,
  wire: (request: Request) => string | undefined = () => undefined,
) {
  const exchanges: Exchange[] = []
  const fetch: Fetch = async (input, init) => {
    const request = new Request(input, init)
    const text = await request.clone().text()
    const headers: Pairs = [...request.headers.entries()].sort(([a], [b]) => (a < b ? -1 : 1))
    const named = wire(request.clone())
    const entry: { -readonly [K in keyof Exchange]: Exchange[K] } = {
      request: {
        method: request.method,
        url: request.url,
        headers,
        body: text === '' ? null : canonicalize(JSON.parse(text)),
      },
      response: null,
      ...(named !== undefined && { wire: named }),
    }
    exchanges.push(entry)
    const response = await inner(request)
    entry.response = {
      status: response.status,
      contentType: response.headers.get('content-type'),
      body: await response.clone().text(),
    }
    return response
  }
  return { fetch, exchanges }
}

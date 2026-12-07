// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Hand-written wire fixtures (ADR 0010, section 6; ADR 0011, section 11): `Request => Response`
// handlers written in the tests, for what the SDK server will not produce, such as the ACTS
// golden payloads. They do not go through lugos's server adapter.
import { cardUrl, type Handler, isRecord, type JsonObject } from './server.ts'

/**
 * Serves `card` at the well-known path under `base`, then answers the n-th JSON-RPC request
 * with `replies[n]`, whose `id` is replaced by the id of the request (the adaptation every
 * golden payload needs); a reply without an `id` is served as it is. Any other request, or one
 * past the last reply, gets a 404.
 */
export function wireFixture(
  base: string,
  card: JsonObject,
  replies: readonly JsonObject[],
): Handler {
  const at = cardUrl(base)
  let next = 0
  return async (request) => {
    if (request.method === 'GET' && request.url === at) return Response.json(card)
    const reply = request.method === 'POST' ? replies[next++] : undefined
    if (reply === undefined) return new Response('Not Found', { status: 404 })
    const body: unknown = await request.json()
    const id = isRecord(body) ? body.id : undefined
    return Response.json('id' in reply ? { ...reply, id } : reply)
  }
}

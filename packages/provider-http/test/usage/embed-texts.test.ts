// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// User task: turn texts into vectors through an embeddings endpoint (`POST /embeddings`), for
// retrieval for example. `provider.embedding(modelId)` is an `EmbeddingPort`: `embed` returns one
// vector per value, in input order, and rejects with a `ProviderError` when the exchange fails.
// Reference: the package README, "Example" and "Behaviour of embedding(modelId).embed(request)".
import { type Fetch, httpProvider, ProviderError } from '@lugos/provider-http'
import { describe, expect, it } from 'vitest'

const baseURL = 'https://inference.example.com/v1'
const signal = new AbortController().signal

/** An embeddings endpoint answering `answer` (a JSON body, or a Response) and keeping each request. */
function endpoint(answer: unknown) {
  const requests: Request[] = []
  const fetch: Fetch = async (input, init) => {
    const request = new Request(input, init)
    requests.push(request)
    return answer instanceof Response ? answer : Response.json(answer)
  }
  return { fetch, requests }
}

describe('embed texts', () => {
  it('given three texts and a dimension, when embed runs, then the body lists the values in order with dimensions as floats, and the vectors come back in input order whatever the order of the response, with the reported tokens', async () => {
    const { fetch, requests } = endpoint({
      data: [
        { index: 2, embedding: [0.3, 0.3] },
        { index: 0, embedding: [0.1, 0.1] },
        { index: 1, embedding: [0.2, 0.2] },
      ],
      usage: { prompt_tokens: 9, total_tokens: 9 },
    })
    const embedder = httpProvider({
      name: 'p',
      baseURL,
      apiKey: () => 'fake-key',
      fetch,
    }).embedding('embedder')

    const { embeddings, usage } = await embedder.embed({
      values: ['first', 'second', 'third'],
      dimensions: 2,
      signal,
    })

    expect(embedder.id).toBe('p:embedder')
    expect(embeddings).toEqual([
      [0.1, 0.1],
      [0.2, 0.2],
      [0.3, 0.3],
    ])
    expect(usage).toEqual({ inputTokens: 9 })
    expect(requests[0]?.url).toBe(`${baseURL}/embeddings`)
    expect(await requests[0]?.json()).toEqual({
      model: 'embedder',
      input: ['first', 'second', 'third'],
      dimensions: 2,
      encoding_format: 'float',
    })
  })

  it('given no dimension and a response without usage or indexes, when embed runs, then no dimensions are sent, the list order is kept and usage is absent', async () => {
    const { fetch, requests } = endpoint({ data: [{ embedding: [1] }, { embedding: [2] }] })

    const response = await httpProvider({ baseURL, fetch })
      .embedding('e')
      .embed({ values: ['a', 'b'], signal })

    expect(response).toEqual({ embeddings: [[1], [2]] })
    expect(await requests[0]?.json()).not.toHaveProperty('dimensions')
  })

  it('given a model with its own key and a provider with conflicting headers, when embed runs, then the model key wins and the content type and accept stay JSON', async () => {
    const { fetch, requests } = endpoint({ data: [{ index: 0, embedding: [1] }] })
    const provider = httpProvider({
      baseURL,
      apiKey: () => 'application',
      headers: { 'content-type': 'text/plain', accept: 'text/html' },
      fetch,
    })

    await provider.embedding('e', { apiKey: () => 'personal' }).embed({ values: ['a'], signal })

    expect(requests[0]?.headers.get('authorization')).toBe('Bearer personal')
    expect(requests[0]?.headers.get('content-type')).toBe('application/json')
    expect(requests[0]?.headers.get('accept')).toBe('application/json')
  })

  it('given a response that does not hold exactly one vector of numbers per value, when embed runs, then it rejects with a ProviderError', async () => {
    const malformed = [
      {},
      { data: [{ index: 0, embedding: [1] }] },
      {
        data: [
          { index: 0, embedding: [1] },
          { index: 0, embedding: [2] },
        ],
      },
      { data: [{ embedding: [1] }, { embedding: ['x'] }] },
      { data: [{ embedding: 'AAAA' }, { embedding: 'AAAA' }] },
      {
        data: [
          { index: 0, embedding: [1] },
          { index: 2, embedding: [2] },
        ],
      },
    ]
    for (const body of malformed) {
      const { fetch } = endpoint(body)
      const embedding = httpProvider({ baseURL, fetch })
        .embedding('e')
        .embed({ values: ['a', 'b'], signal })
      await expect(embedding).rejects.toBeInstanceOf(ProviderError)
      await expect(embedding).rejects.toMatchObject({
        status: 200,
        code: 'provider_error',
        retryable: false,
      })
    }
  })

  it('given an endpoint error, an aborted signal and a key that cannot be read, when embed runs, then it rejects with the ProviderError, with the abort reason, and with credentials_unavailable without sending anything', async () => {
    const refused = endpoint(
      Response.json({ error: { message: 'invalid key', type: 'auth' } }, { status: 401 }),
    )
    await expect(
      httpProvider({ baseURL, fetch: refused.fetch })
        .embedding('e')
        .embed({ values: ['a'], signal }),
    ).rejects.toMatchObject({
      status: 401,
      providerCode: 'auth',
      retryable: false,
    })

    const aborted = new AbortController()
    aborted.abort('cancelled')
    const { fetch, requests } = endpoint({ data: [] })
    await expect(
      httpProvider({ baseURL, fetch })
        .embedding('e')
        .embed({ values: ['a'], signal: aborted.signal }),
    ).rejects.toBe('cancelled')

    const noKey = httpProvider({ baseURL, fetch }).embedding('e', {
      apiKey: async () => {
        throw new Error('no token')
      },
    })
    await expect(noKey.embed({ values: ['a'], signal })).rejects.toMatchObject({
      code: 'credentials_unavailable',
    })
    expect(requests).toHaveLength(0)
  })
})

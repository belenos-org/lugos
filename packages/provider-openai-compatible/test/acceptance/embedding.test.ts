// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-P7: embeddings over a hand-written cassette of the OpenAI-compatible wire format.
import { fileURLToPath } from 'node:url'
import { recordReplay } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { openAICompatible, ProviderError } from '../../src/index.ts'

const baseURL = 'https://api.example.invalid/v1'
const modelId = 'bge-multilingual-gemma2'

/** A fetch over the cassettes in `test/cassettes/<name>` that also records the bodies sent. */
function cassettes(name: string) {
  const replay = recordReplay({
    dir: fileURLToPath(new URL(`../cassettes/${name}`, import.meta.url)),
    mode: 'replay',
  })
  const sent: unknown[] = []
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    sent.push({ url: request.url, body: JSON.parse(await request.clone().text()) })
    return replay(request)
  }
  return { fetch, sent }
}

describe('openAICompatible embedding', () => {
  it('FR-P7: given an embeddings cassette, when embed runs, then the input order is kept and dimensions is passed', async () => {
    const { fetch, sent } = cassettes('embeddings')
    const model = openAICompatible({
      name: 'scaleway',
      baseURL,
      apiKey: () => 'test-key',
      fetch,
    }).embedding(modelId)

    const response = await model.embed({
      values: ['first', 'second', 'third'],
      dimensions: 3,
      signal: new AbortController().signal,
    })

    expect(model.id).toBe(`scaleway:${modelId}`)
    expect(sent).toEqual([
      {
        url: `${baseURL}/embeddings`,
        body: {
          model: modelId,
          input: ['first', 'second', 'third'],
          dimensions: 3,
          encoding_format: 'float',
        },
      },
    ])
    // The cassette lists the embeddings out of order; they come back in input order.
    expect(response).toEqual({
      embeddings: [
        [0.1, 0.2, 0.3],
        [0.4, 0.5, 0.6],
        [0.7, 0.8, 0.9],
      ],
      usage: { inputTokens: 6 },
    })
  })

  it('rejects with a ProviderError on an error status, and with the reason on an abort', async () => {
    const { fetch } = cassettes('embeddings-error-401')
    const model = openAICompatible({ baseURL, apiKey: () => 'test-key', fetch }).embedding(modelId)
    const failure = model.embed({ values: ['first'], signal: new AbortController().signal })
    await expect(failure).rejects.toBeInstanceOf(ProviderError)
    await expect(failure).rejects.toMatchObject({
      status: 401,
      code: 'provider_error',
      providerCode: 'invalid_api_key',
    })

    const controller = new AbortController()
    controller.abort()
    const aborted = model.embed({ values: ['first'], signal: controller.signal })
    await expect(aborted).rejects.toBe(controller.signal.reason)
  })
})

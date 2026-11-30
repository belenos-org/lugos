// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-P8: transcription over hand-written cassettes of the OpenAI-compatible wire format, whose
// multipart request bodies recordReplay matches part by part.
import { fileURLToPath } from 'node:url'
import { recordReplay } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { openAICompatible, ProviderError } from '../../src/index.ts'

const baseURL = 'https://api.example.invalid/v1'
const modelId = 'whisper-large-v3'
const audio = new TextEncoder().encode('RIFF fake audio WAVE')

/**
 * A fetch over the cassettes in `test/cassettes/<name>`, and the requests it received. Each
 * cassette holds the multipart form expected on the wire, part by part: a request is answered
 * only when its file (name, media type, size and digest) and its fields match.
 */
function cassettes(name: string) {
  const replay = recordReplay({
    dir: fileURLToPath(new URL(`../cassettes/${name}`, import.meta.url)),
    mode: 'replay',
  })
  const sent: Request[] = []
  const fetch = (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    sent.push(request)
    return replay(request)
  }
  return { fetch, sent }
}

describe('openAICompatible transcription', () => {
  it('FR-P8: given a transcription cassette, when transcribe runs, then a multipart body with file, model and language is sent, and the text and the returned segments come out', async () => {
    const { fetch, sent } = cassettes('transcription-segments')
    const model = openAICompatible({
      name: 'scaleway',
      baseURL,
      apiKey: () => 'test-key',
      fetch,
    }).transcription(modelId)

    const response = await model.transcribe({
      audio,
      mediaType: 'audio/wav',
      language: 'fr',
      signal: new AbortController().signal,
    })

    expect(model.id).toBe(`scaleway:${modelId}`)
    expect(sent).toHaveLength(1)
    expect(sent[0]?.url).toBe(`${baseURL}/audio/transcriptions`)
    expect(sent[0]?.headers.get('content-type')).toMatch(/^multipart\/form-data; ?boundary=/)
    expect(response).toEqual({
      text: 'Bonjour. Comment allez-vous ?',
      segments: [
        { start: 0, end: 1.2, text: 'Bonjour.' },
        { start: 1.2, end: 3.04, text: 'Comment allez-vous ?' },
      ],
      language: 'french',
    })
  })

  it('sends no language for a Blob without one, and returns empty segments when none come back', async () => {
    const { fetch } = cassettes('transcription-text')
    const model = openAICompatible({ baseURL, apiKey: () => 'test-key', fetch }).transcription(
      modelId,
    )

    const response = await model.transcribe({
      audio: new Blob([audio]),
      mediaType: 'audio/mpeg',
      signal: new AbortController().signal,
    })

    expect(response).toEqual({ text: 'Hello.', segments: [] })
  })

  it('rejects with a ProviderError on an error status, and with the reason on an abort', async () => {
    const { fetch } = cassettes('transcription-error-400')
    const model = openAICompatible({ baseURL, apiKey: () => 'test-key', fetch }).transcription(
      modelId,
    )
    const failure = model.transcribe({
      audio,
      mediaType: 'audio/wav',
      signal: new AbortController().signal,
    })
    await expect(failure).rejects.toBeInstanceOf(ProviderError)
    await expect(failure).rejects.toMatchObject({ status: 400, code: 'provider_error' })

    const controller = new AbortController()
    controller.abort()
    const aborted = model.transcribe({ audio, mediaType: 'audio/wav', signal: controller.signal })
    await expect(aborted).rejects.toBe(controller.signal.reason)
  })
})

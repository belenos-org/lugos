// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// User task: turn a recording into text through an audio-transcriptions endpoint
// (`POST /audio/transcriptions`). `provider.transcription(modelId)` is a `TranscriptionPort`:
// `transcribe` sends the audio as a multipart form and returns the text, the language and the
// timed segments; it rejects with a `ProviderError` when the exchange fails. Reference: the
// package README, "Example" and "Behaviour of transcription(modelId).transcribe(request)".
import { type Fetch, httpProvider, ProviderError } from '@lugos/provider-http'
import { describe, expect, it } from 'vitest'

const baseURL = 'https://inference.example.com/v1'
const signal = new AbortController().signal

/** A transcription endpoint answering `answer` (a JSON body, or a Response) and keeping each request. */
function endpoint(answer: unknown = { text: 'Bonjour.' }) {
  const requests: Request[] = []
  const fetch: Fetch = async (input, init) => {
    const request = new Request(input, init)
    requests.push(request)
    return answer instanceof Response ? answer : Response.json(answer)
  }
  return { fetch, requests }
}

describe('transcribe audio', () => {
  it('given a WAV recording and a language, when transcribe runs, then a form with file, model, language and verbose_json is sent, and the text, the language and each segment come back', async () => {
    const { fetch, requests } = endpoint({
      task: 'transcribe',
      language: 'french',
      duration: 2,
      text: 'Bonjour. Au revoir.',
      segments: [
        { id: 0, seek: 0, start: 0, end: 1, text: ' Bonjour.', tokens: [1] },
        { id: 1, seek: 0, start: 1, end: 2, text: ' Au revoir.', tokens: [2] },
      ],
    })
    const listener = httpProvider({
      name: 'p',
      baseURL,
      apiKey: () => 'fake-key',
      fetch,
    }).transcription('listener')

    const transcript = await listener.transcribe({
      audio: new TextEncoder().encode('RIFF fake audio WAVE'),
      mediaType: 'audio/wav',
      language: 'fr',
      signal,
    })

    expect(listener.id).toBe('p:listener')
    expect(transcript).toEqual({
      text: 'Bonjour. Au revoir.',
      language: 'french',
      segments: [
        { start: 0, end: 1, text: ' Bonjour.' },
        { start: 1, end: 2, text: ' Au revoir.' },
      ],
    })
    expect(requests[0]?.url).toBe(`${baseURL}/audio/transcriptions`)
    // The file part is typed with the request's media type, as sent on the wire.
    expect(await requests[0]?.clone().text()).toContain(
      'filename="audio.wav"\r\nContent-Type: audio/wav\r\n',
    )
    const form = await requests[0]?.formData()
    expect([...(form?.keys() ?? [])]).toEqual(['file', 'model', 'language', 'response_format'])
    const file = form?.get('file')
    expect(file instanceof File && [file.name, await file.text()]).toEqual([
      'audio.wav',
      'RIFF fake audio WAVE',
    ])
    expect([form?.get('model'), form?.get('language'), form?.get('response_format')]).toEqual([
      'listener',
      'fr',
      'verbose_json',
    ])
  })

  it('given a Blob without a language and an endpoint that returns no segments, when transcribe runs, then no language is sent and segments is empty', async () => {
    const { fetch, requests } = endpoint({ text: 'Hi.' })

    const transcript = await httpProvider({ baseURL, fetch })
      .transcription('t')
      .transcribe({ audio: new Blob(['ogg bytes']), mediaType: 'audio/ogg', signal })

    expect(transcript).toEqual({ text: 'Hi.', segments: [] })
    expect(await requests[0]?.clone().text()).toContain(
      'filename="audio.ogg"\r\nContent-Type: audio/ogg\r\n',
    )
    const form = await requests[0]?.formData()
    expect([...(form?.keys() ?? [])]).toEqual(['file', 'model', 'response_format'])
  })

  it('given each media type, when transcribe runs, then the file is named audio.<extension>, since endpoints read the format from it', async () => {
    const names: string[] = []
    for (const mediaType of [
      'audio/mpeg',
      'audio/x-wav',
      'audio/wave',
      'audio/webm; codecs=opus',
      'audio/flac',
      'application/octet-stream',
      'nonsense',
    ]) {
      const { fetch, requests } = endpoint()
      await httpProvider({ baseURL, fetch })
        .transcription('t')
        .transcribe({ audio: new Uint8Array([1]), mediaType, signal })
      const file = (await requests[0]?.formData())?.get('file')
      names.push(file instanceof File ? file.name : '')
    }
    expect(names).toEqual([
      'audio.mp3',
      'audio.wav',
      'audio.wav',
      'audio.webm',
      'audio.flac',
      'audio.octet-stream',
      'audio',
    ])
  })

  it('given a model with an x-api-key header, when transcribe runs, then the header is sent with no Authorization and the content type stays multipart', async () => {
    const { fetch, requests } = endpoint()
    await httpProvider({ baseURL, headers: { 'Content-Type': 'text/plain' }, fetch })
      .transcription('t', { headers: async () => ({ 'x-api-key': 'fake-key' }) })
      .transcribe({ audio: new Uint8Array([1]), mediaType: 'audio/mpeg', signal })

    expect(requests[0]?.headers.get('x-api-key')).toBe('fake-key')
    expect(requests[0]?.headers.has('authorization')).toBe(false)
    expect(requests[0]?.headers.get('content-type')).toMatch(/^multipart\/form-data; boundary=/)
  })

  it('given a response without text, with a malformed segment or an HTTP error, and an aborted signal, when transcribe runs, then it rejects with a ProviderError, or with the abort reason', async () => {
    for (const body of [
      { segments: [] },
      { text: 'Hi.', segments: [{ start: 0, text: 'Hi.' }] },
      'Hi.',
    ]) {
      const { fetch } = endpoint(body)
      const transcription = httpProvider({ baseURL, fetch })
        .transcription('t')
        .transcribe({ audio: new Uint8Array([1]), mediaType: 'audio/wav', signal })
      await expect(transcription).rejects.toBeInstanceOf(ProviderError)
      await expect(transcription).rejects.toMatchObject({ status: 200, code: 'provider_error' })
    }

    const refused = endpoint(
      Response.json(
        { error: { message: 'unsupported format', code: 'bad_audio' } },
        { status: 400 },
      ),
    )
    await expect(
      httpProvider({ baseURL, fetch: refused.fetch })
        .transcription('t')
        .transcribe({ audio: new Uint8Array([1]), mediaType: 'audio/wav', signal }),
    ).rejects.toMatchObject({ status: 400, providerCode: 'bad_audio', retryable: false })

    const aborted = new AbortController()
    aborted.abort('cancelled')
    await expect(
      httpProvider({ baseURL, fetch: endpoint().fetch })
        .transcription('t')
        .transcribe({ audio: new Uint8Array([1]), mediaType: 'audio/wav', signal: aborted.signal }),
    ).rejects.toBe('cancelled')
  })
})

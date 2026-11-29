// SPDX-License-Identifier: CECILL-C
// FR-P8: transcription over hand-written cassettes of the OpenAI-compatible wire format.
import { fileURLToPath } from 'node:url'
import { recordReplay } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { openAICompatible, ProviderError } from '../../src/index.ts'

const baseURL = 'https://api.example.invalid/v1'
const modelId = 'whisper-large-v3'
const audio = new TextEncoder().encode('RIFF fake audio WAVE')

type Field = string | { readonly name: string; readonly type: string; readonly text: string }
type Sent = {
  readonly url: string
  readonly contentType: string | null
  readonly fields: Readonly<Record<string, Field>>
}

/** The fields of a multipart body as sent, read from the wire text rather than re-parsed. */
function fieldsOf(contentType: string, body: string): Record<string, Field> {
  const boundary = /boundary="?([^";]+)"?/.exec(contentType)?.[1] ?? ''
  const fields: Record<string, Field> = {}
  for (const part of body.split(`--${boundary}`).slice(1, -1)) {
    const [head = '', ...rest] = part.replace(/^\r\n/, '').split('\r\n\r\n')
    const text = rest.join('\r\n\r\n').replace(/\r\n$/, '')
    const name = /\bname="([^"]*)"/.exec(head)?.[1] ?? ''
    const file = /\bfilename="([^"]*)"/.exec(head)?.[1]
    const type = /^content-type:\s*(.+)$/im.exec(head)?.[1] ?? ''
    fields[name] = file === undefined ? text : { name: file, type, text }
  }
  return fields
}

/**
 * A fetch over the cassettes in `test/cassettes/<name>` that also records the form sent.
 * recordReplay compares a non-JSON body as text, and a multipart body carries a random
 * boundary, so the request is replayed with its form fields as a JSON body instead.
 */
function cassettes(name: string) {
  const replay = recordReplay({
    dir: fileURLToPath(new URL(`../cassettes/${name}`, import.meta.url)),
    mode: 'replay',
  })
  const sent: Sent[] = []
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    const contentType = request.headers.get('content-type')
    const fields = fieldsOf(contentType ?? '', await request.clone().text())
    sent.push({ url: request.url, contentType, fields })
    return replay(request.url, {
      method: request.method,
      body: JSON.stringify(fields),
      signal: request.signal,
    })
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
    expect(sent[0]?.contentType).toMatch(/^multipart\/form-data; ?boundary=/)
    expect(sent[0]?.fields).toEqual({
      file: { name: 'audio.wav', type: 'audio/wav', text: 'RIFF fake audio WAVE' },
      model: modelId,
      language: 'fr',
      response_format: 'verbose_json',
    })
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
    const { fetch, sent } = cassettes('transcription-text')
    const model = openAICompatible({ baseURL, apiKey: () => 'test-key', fetch }).transcription(
      modelId,
    )

    const response = await model.transcribe({
      audio: new Blob([audio]),
      mediaType: 'audio/mpeg',
      signal: new AbortController().signal,
    })

    expect(sent[0]?.fields).toEqual({
      file: { name: 'audio.mp3', type: 'audio/mpeg', text: 'RIFF fake audio WAVE' },
      model: modelId,
      response_format: 'verbose_json',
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

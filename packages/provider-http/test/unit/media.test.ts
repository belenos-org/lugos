// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The pure wire mapping of embeddings and transcription: request bodies, forms and responses.
import { describe, expect, it } from 'vitest'
import { embeddingBody, embeddingResponseOf } from '../../src/mapping/embedding.ts'
import { ProviderError } from '../../src/mapping/errors.ts'
import {
  fileNameOf,
  transcriptionForm,
  transcriptionResponseOf,
} from '../../src/mapping/transcription.ts'

describe('embeddingBody', () => {
  it('sends the values in order, as floats, with dimensions only when set', () => {
    expect(embeddingBody('m', { values: ['a', 'b'] })).toEqual({
      model: 'm',
      input: ['a', 'b'],
      encoding_format: 'float',
    })
    expect(embeddingBody('m', { values: ['a'], dimensions: 8 })).toEqual({
      model: 'm',
      input: ['a'],
      dimensions: 8,
      encoding_format: 'float',
    })
  })
})

describe('embeddingResponseOf', () => {
  it('orders the embeddings by index and maps prompt_tokens to inputTokens', () => {
    const value = {
      data: [
        { index: 1, embedding: [2] },
        { index: 0, embedding: [1] },
      ],
      usage: { prompt_tokens: 4, total_tokens: 4 },
    }
    expect(embeddingResponseOf(200, value, 2)).toEqual({
      embeddings: [[1], [2]],
      usage: { inputTokens: 4 },
    })
  })

  it('omits usage when none is reported, and takes the list order without indexes', () => {
    expect(embeddingResponseOf(200, { data: [{ embedding: [1] }, { embedding: [2] }] }, 2)).toEqual(
      { embeddings: [[1], [2]] },
    )
  })

  it.each([
    ['no data', {}],
    ['a missing value', { data: [{ index: 0, embedding: [1] }] }],
    [
      'a duplicated index',
      {
        data: [
          { index: 0, embedding: [1] },
          { index: 0, embedding: [2] },
        ],
      },
    ],
    ['a non-number', { data: [{ embedding: [1] }, { embedding: ['x'] }] }],
    ['a base64 string', { data: [{ embedding: 'AAAA' }, { embedding: 'AAAA' }] }],
  ])('turns a response with %s into a ProviderError', (_name, value) => {
    const failure = embeddingResponseOf(200, value, 2)
    expect(failure).toBeInstanceOf(ProviderError)
    expect(failure).toMatchObject({ status: 200, code: 'provider_error', retryable: false })
  })
})

describe('transcriptionForm', () => {
  it('holds file, model, language and response_format verbose_json, in that order', async () => {
    const form = transcriptionForm('w', {
      audio: new Uint8Array([104, 105]),
      mediaType: 'audio/wav',
      language: 'fr',
    })
    expect([...form.keys()]).toEqual(['file', 'model', 'language', 'response_format'])
    const file = form.get('file')
    expect(file).toBeInstanceOf(Blob)
    expect(file instanceof File ? [file.name, file.type, await file.text()] : []).toEqual([
      'audio.wav',
      'audio/wav',
      'hi',
    ])
    expect(form.get('model')).toBe('w')
    expect(form.get('language')).toBe('fr')
    expect(form.get('response_format')).toBe('verbose_json')
  })

  it('leaves language out when unset and keeps a Blob under the request media type', async () => {
    const form = transcriptionForm('w', { audio: new Blob(['hi']), mediaType: 'audio/ogg' })
    expect([...form.keys()]).toEqual(['file', 'model', 'response_format'])
    const file = form.get('file')
    expect(file instanceof File ? [file.name, file.type, await file.text()] : []).toEqual([
      'audio.ogg',
      'audio/ogg',
      'hi',
    ])
  })

  it.each([
    ['audio/mpeg', 'audio.mp3'],
    ['audio/wav', 'audio.wav'],
    ['audio/x-wav', 'audio.wav'],
    ['audio/wave', 'audio.wav'],
    ['audio/webm; codecs=opus', 'audio.webm'],
    ['audio/flac', 'audio.flac'],
    ['application/octet-stream', 'audio.octet-stream'],
    ['nonsense', 'audio'],
  ])('names a %s file %s', (mediaType, name) => {
    expect(fileNameOf(mediaType)).toBe(name)
  })
})

describe('transcriptionResponseOf', () => {
  it('keeps text, language and the start, end and text of each segment', () => {
    const value = {
      task: 'transcribe',
      language: 'english',
      duration: 2,
      text: 'Hi. Bye.',
      segments: [
        { id: 0, seek: 0, start: 0, end: 1, text: ' Hi.', tokens: [1] },
        { id: 1, seek: 0, start: 1, end: 2, text: ' Bye.', tokens: [2] },
      ],
    }
    expect(transcriptionResponseOf(200, value)).toEqual({
      text: 'Hi. Bye.',
      segments: [
        { start: 0, end: 1, text: ' Hi.' },
        { start: 1, end: 2, text: ' Bye.' },
      ],
      language: 'english',
    })
  })

  it('returns empty segments when none are returned', () => {
    expect(transcriptionResponseOf(200, { text: 'Hi.' })).toEqual({ text: 'Hi.', segments: [] })
  })

  it.each([
    ['no text', { segments: [] }],
    ['a malformed segment', { text: 'Hi.', segments: [{ start: 0, text: 'Hi.' }] }],
    ['a non-object', 'Hi.'],
  ])('turns a response with %s into a ProviderError', (_name, value) => {
    const failure = transcriptionResponseOf(200, value)
    expect(failure).toBeInstanceOf(ProviderError)
    expect(failure).toMatchObject({ status: 200, code: 'provider_error' })
  })
})

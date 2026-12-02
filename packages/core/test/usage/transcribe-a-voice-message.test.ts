// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: answer a voice message: a TranscriptionPort adapter turns the audio into text, which the
// application passes to the agent as the user's input. The adapter is written here; a real one
// calls a speech-to-text service the application chose.
// Guide: packages/core/README.md, API surface, ports (`TranscriptionPort`).

import {
  defineAgent,
  type ModelPort,
  type ModelRequest,
  type TranscriptionPort,
  type TranscriptionRequest,
  type TranscriptionResponse,
  type TranscriptionSegment,
} from '@lugos/core'
import { describe, expect, it } from 'vitest'

/** A transcription adapter that recognises one recording, as a scripted test double. */
function scriptedTranscriber(segments: readonly TranscriptionSegment[]) {
  const received: TranscriptionRequest[] = []
  const port: TranscriptionPort = {
    id: 'test:speech',
    async transcribe(request): Promise<TranscriptionResponse> {
      received.push(request)
      return { text: segments.map((segment) => segment.text).join(' '), segments, language: 'en' }
    },
  }
  return { port, received }
}

describe('transcribe a voice message', () => {
  it('given a voice message and a transcription adapter, when the application transcribes it and runs the agent on the text, then the model receives the transcript as user input', async () => {
    const { port, received } = scriptedTranscriber([
      { start: 0, end: 1.4, text: 'Where is' },
      { start: 1.4, end: 2.9, text: 'my order A-1001?' },
    ])
    const requests: ModelRequest[] = []
    const model: ModelPort = {
      id: 'test:scripted',
      async *stream(request) {
        requests.push(request)
        yield { type: 'text-delta', delta: 'It ships Thursday.' }
        yield {
          type: 'finish',
          finishReason: { unified: 'stop' },
          usage: { inputTokens: 12, outputTokens: 4 },
        }
      },
    }
    const agent = defineAgent({ name: 'voice', model, budget: { maxSteps: 1 } })
    const audio = new Uint8Array([0x52, 0x49, 0x46, 0x46]) // the first bytes of a WAV file

    const transcript = await port.transcribe({
      audio,
      mediaType: 'audio/wav',
      language: 'en',
      signal: new AbortController().signal,
    })
    const result = await agent.run(transcript.text).result

    expect(received[0]).toMatchObject({ mediaType: 'audio/wav', language: 'en' })
    expect(transcript.segments.at(-1)?.end).toBe(2.9)
    expect(requests[0]?.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'Where is my order A-1001?' }] },
    ])
    expect(result.output).toBe('It ships Thursday.')
  })
})

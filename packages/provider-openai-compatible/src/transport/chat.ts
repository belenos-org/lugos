// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The chat ModelPort: one streamed chat-completions request, read as server-sent events.
import type { ModelPort, ModelRequest, ModelStreamPart } from '@lugos/core'
import { createParser } from 'eventsource-parser'
import { ProviderError } from '../mapping/errors.ts'
import { chatBody, type MaxTokensField } from '../mapping/request.ts'
import { endOfStream, initialChunkState, readEvent } from '../mapping/stream.ts'
import { post, type Transport } from './http.ts'

/** The `data` field of each server-sent event of `body`, in order. */
async function* events(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  const queue: string[] = []
  const parser = createParser({ onEvent: (event) => queue.push(event.data) })
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      parser.feed(decoder.decode(value, { stream: true }))
      yield* queue.splice(0)
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

async function* streamChat(
  transport: Transport,
  modelId: string,
  maxTokensField: MaxTokensField,
  request: ModelRequest,
): AsyncGenerator<ModelStreamPart> {
  const { signal } = request
  signal.throwIfAborted()
  const body = JSON.stringify(chatBody(modelId, request, maxTokensField))
  const response = await post(transport, '/chat/completions', body, 'text/event-stream', signal)
  if ('failure' in response) {
    yield { type: 'error', error: response.failure, requestSent: response.requestSent }
    return
  }
  let state = initialChunkState
  try {
    if (response.body !== null) {
      for await (const data of events(response.body)) {
        const step = readEvent(state, data, response.status)
        state = step.state
        for (const part of step.parts) {
          signal.throwIfAborted()
          yield part
          if (part.type === 'error') return
        }
        if (state.done) break
      }
    }
  } catch (cause) {
    signal.throwIfAborted()
    const message = cause instanceof Error ? cause.message : String(cause)
    yield { type: 'error', error: new ProviderError({ status: 0, message, cause }) }
    return
  }
  for (const part of endOfStream(state)) {
    signal.throwIfAborted()
    yield part
  }
}

/** A ModelPort for `modelId`, identified as `id`. Nothing is sent before iteration starts. */
export function chatModel(
  transport: Transport,
  id: string,
  modelId: string,
  maxTokensField: MaxTokensField,
): ModelPort {
  return { id, stream: (request) => streamChat(transport, modelId, maxTokensField, request) }
}

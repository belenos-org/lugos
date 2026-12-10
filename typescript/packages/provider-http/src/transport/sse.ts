// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The streamed model call both wire formats share: one POST, then server-sent events folded into
// stream parts by a pure fold of the mapping layer.
import type { ModelStreamPart } from '@lugos/core'
import { createParser } from 'eventsource-parser'
import { ProviderError } from '../mapping/errors.ts'
import type { ModelBody } from './credentials.ts'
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

/** A wire format's reading of a stream: a pure fold over each event's `data` field. */
export type EventFold<State> = {
  readonly initial: State
  /** Folds one `data` field; `status` is the HTTP status of the response being read. */
  read(
    state: State,
    data: string,
    status: number,
  ): { readonly state: State; readonly parts: readonly ModelStreamPart[] }
  /** Whether the stream has said all it will: the rest of the body is not read. */
  finished(state: State): boolean
  /** The parts that close the stream, `finish` last. */
  end(state: State): readonly ModelStreamPart[]
}

/**
 * Maps the body with `body()`, posts it to `path` and yields the folded parts. A body the wire
 * format cannot carry (a ProviderError thrown by the mapping, not sent and not charged), a failed
 * post, a body that cannot be read and an `error` part each end the stream with one `error` part.
 * Once `signal` aborts, iteration rejects with `signal.reason` and yields nothing more; it is
 * checked before posting.
 */
export async function* streamParts<State>(
  transport: Transport,
  path: string,
  body: () => ModelBody,
  signal: AbortSignal,
  fold: EventFold<State>,
): AsyncGenerator<ModelStreamPart> {
  signal.throwIfAborted()
  let mapped: ModelBody
  try {
    mapped = body()
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error
    yield { type: 'error', error, requestSent: false }
    return
  }
  const response = await post(transport, path, mapped, 'text/event-stream', signal)
  if ('failure' in response) {
    yield { type: 'error', error: response.failure, requestSent: response.requestSent }
    return
  }
  let state = fold.initial
  try {
    if (response.body !== null) {
      for await (const data of events(response.body)) {
        const step = fold.read(state, data, response.status)
        state = step.state
        for (const part of step.parts) {
          signal.throwIfAborted()
          yield part
          if (part.type === 'error') return
        }
        if (fold.finished(state)) break
      }
    }
  } catch (cause) {
    signal.throwIfAborted()
    const message = cause instanceof Error ? cause.message : String(cause)
    yield { type: 'error', error: new ProviderError({ status: 0, message, cause }) }
    return
  }
  for (const part of fold.end(state)) {
    signal.throwIfAborted()
    yield part
  }
}

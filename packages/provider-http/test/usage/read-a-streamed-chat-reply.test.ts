// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// User task: read what a chat model call yields, to drive a model without an agent or to know
// what the agent sees. Text deltas come as they arrive; tool calls, assembled from their
// fragments, and the `finish` part come at the end. Reference: the package README, "Behaviour of
// chat(modelId).stream(request)".
import type { ModelRequest, ModelStreamPart } from '@lugos/core'
import { type Fetch, httpProvider, ProviderError } from '@lugos/provider-http'
import { describe, expect, it } from 'vitest'

/** A chat model whose endpoint streams `body`, a server-sent event stream, as it is. */
const modelStreaming = (body: string) => {
  const fetch: Fetch = async () =>
    new Response(body, { headers: { 'content-type': 'text/event-stream' } })
  return httpProvider({ baseURL: 'https://inference.example.com/v1', fetch }).chat('m')
}
const event = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`
const choice = (delta: object, finish_reason: string | null = null) => ({
  choices: [{ index: 0, delta, finish_reason }],
})
const DONE = 'data: [DONE]\n\n'

const request: ModelRequest = {
  messages: [{ role: 'user', content: [{ type: 'text', text: 'Hello?' }] }],
  tools: [],
  toolChoice: 'auto',
  responseFormat: { type: 'text' },
  signal: new AbortController().signal,
}

async function drain(stream: AsyncIterable<ModelStreamPart>): Promise<ModelStreamPart[]> {
  const parts: ModelStreamPart[] = []
  for await (const part of stream) parts.push(part)
  return parts
}

describe('read a streamed chat reply', () => {
  it('given text deltas, an empty delta and usage reported in each chunk, when the reply is read, then the text comes out as it arrives and the finish part carries the last usage reported', async () => {
    const parts = await drain(
      modelStreaming(
        [
          event({
            ...choice({ content: 'Hel' }),
            usage: { prompt_tokens: 9, completion_tokens: 1 },
          }),
          event({ ...choice({ content: '' }), usage: null }),
          event({
            ...choice({ content: 'lo.' }),
            usage: { prompt_tokens: 9, completion_tokens: 2 },
          }),
          event({ ...choice({}, 'stop'), usage: { prompt_tokens: 9, completion_tokens: 3 } }),
          DONE,
        ].join(''),
      ).stream(request),
    )

    expect(parts).toEqual([
      { type: 'text-delta', delta: 'Hel' },
      { type: 'text-delta', delta: 'lo.' },
      {
        type: 'finish',
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: { inputTokens: 9, outputTokens: 3 },
      },
    ])
  })

  it('given a server that reports usage in a final chunk with no choices, after the finish reason, as stream_options.include_usage asks, when the reply is read, then that chunk is read and finish carries its usage', async () => {
    const parts = await drain(
      modelStreaming(
        [
          event(choice({ content: 'Hello.' })),
          event({ ...choice({}, 'stop'), usage: null }),
          event({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 2 } }),
          DONE,
        ].join(''),
      ).stream(request),
    )

    expect(parts).toEqual([
      { type: 'text-delta', delta: 'Hello.' },
      {
        type: 'finish',
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: { inputTokens: 12, outputTokens: 2 },
      },
    ])
  })

  it('given a body that arrives in network chunks splitting an event mid-line and an accented character in two, when the reply is read, then the text delta comes out intact', async () => {
    const bytes = new TextEncoder().encode(
      event(choice({ content: 'Café prêt.' })) + event(choice({}, 'stop')) + DONE,
    )
    const split = bytes.indexOf(0xc3) + 1 // inside the two bytes of "é"
    const fetch: Fetch = async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes.slice(0, split))
            controller.enqueue(bytes.slice(split))
            controller.close()
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      )
    const model = httpProvider({ baseURL: 'https://inference.example.com/v1', fetch }).chat('m')

    const parts = await drain(model.stream(request))

    expect(parts[0]).toEqual({ type: 'text-delta', delta: 'Café prêt.' })
  })

  it('given two tool calls in parallel whose fragments are keyed by index, when the reply is read, then two complete tool-call parts come out, in index order, before finish', async () => {
    const call = (index: number, fragment: object) =>
      event(choice({ tool_calls: [{ index, ...fragment }] }))
    const parts = await drain(
      modelStreaming(
        [
          // The second call's first fragment arrives before the first call's.
          call(1, { id: 'c2', type: 'function', function: { name: 'time', arguments: '{"tz"' } }),
          call(0, { id: 'c1', type: 'function', function: { name: 'weather', arguments: '' } }),
          call(0, { function: { arguments: '{"city":' } }),
          call(1, { function: { arguments: ':"CET"}' } }),
          call(0, { function: { arguments: '"Paris"}' } }),
          event(choice({}, 'tool_calls')),
          DONE,
        ].join(''),
      ).stream(request),
    )

    expect(parts).toEqual([
      { type: 'tool-call', callId: 'c1', name: 'weather', input: '{"city":"Paris"}' },
      { type: 'tool-call', callId: 'c2', name: 'time', input: '{"tz":"CET"}' },
      { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' } },
    ])
  })

  it('given a server that sends tool-call fragments without index, when the reply is read, then each new id starts a new tool call and a fragment without id continues the last one', async () => {
    const calls = (...fragments: object[]) => event(choice({ tool_calls: fragments }))
    const parts = await drain(
      modelStreaming(
        [
          calls({ id: 'a', function: { name: 'f', arguments: '{"q":1}' } }),
          calls({ id: 'b', function: { name: 'g', arguments: '{"q":' } }),
          calls({ function: { arguments: '2}' } }),
          calls(
            { id: 'c', function: { name: 'h', arguments: '{}' } },
            { id: 'd', function: { name: 'k', arguments: '[' } },
            { function: { arguments: ']' } },
          ),
          event(choice({}, 'tool_calls')),
          DONE,
        ].join(''),
      ).stream(request),
    )

    expect(parts.filter((part) => part.type === 'tool-call')).toEqual([
      { type: 'tool-call', callId: 'a', name: 'f', input: '{"q":1}' },
      { type: 'tool-call', callId: 'b', name: 'g', input: '{"q":2}' },
      { type: 'tool-call', callId: 'c', name: 'h', input: '{}' },
      { type: 'tool-call', callId: 'd', name: 'k', input: '[]' },
    ])
  })

  it('given each finish_reason a server sends, when the reply is read, then finish holds the unified reason and the raw one', async () => {
    const cases = [
      ['stop', 'stop'],
      ['length', 'length'],
      ['content_filter', 'content-filter'],
      ['tool_calls', 'tool-calls'],
      ['function_call', 'tool-calls'],
      ['error', 'error'],
      ['eos', 'other'],
    ] as const
    for (const [raw, unified] of cases) {
      const parts = await drain(modelStreaming(event(choice({}, raw)) + DONE).stream(request))
      expect(parts).toEqual([{ type: 'finish', finishReason: { unified, raw } }])
    }
  })

  it('given a stream cut before [DONE] and before any finish reason, when the reply is read, then the unfinished tool call is passed through unmodified and finish is interrupted, which the agent does not take as an answer', async () => {
    const cut = event(
      choice({ tool_calls: [{ index: 0, id: 'c', function: { name: 'f', arguments: '{"a' } }] }),
    )
    expect(await drain(modelStreaming(cut).stream(request))).toEqual([
      { type: 'tool-call', callId: 'c', name: 'f', input: '{"a' },
      { type: 'finish', finishReason: { unified: 'interrupted' } },
    ])

    // [DONE] without a finish reason is a finished reply of unknown kind; a finish reason
    // without [DONE] is kept.
    expect(
      await drain(modelStreaming(event(choice({ content: 'Hi' })) + DONE).stream(request)),
    ).toEqual([
      { type: 'text-delta', delta: 'Hi' },
      { type: 'finish', finishReason: { unified: 'other' } },
    ])
    const finished = event({ ...choice({}, 'length'), usage: { prompt_tokens: 3 } })
    expect(await drain(modelStreaming(finished).stream(request))).toEqual([
      {
        type: 'finish',
        finishReason: { unified: 'length', raw: 'length' },
        usage: { inputTokens: 3 },
      },
    ])
  })

  it('given an error envelope or data that is not JSON inside a 200 stream, when the reply is read, then the stream ends with one error part holding a ProviderError, and no finish part', async () => {
    const envelope = event({ error: { message: 'overloaded', type: 'server_error', code: null } })
    const parts = await drain(
      modelStreaming(event(choice({ content: 'Hel' })) + envelope + DONE).stream(request),
    )
    expect(parts).toHaveLength(2)
    expect(parts[0]).toEqual({ type: 'text-delta', delta: 'Hel' })
    const failure = parts[1]?.type === 'error' ? parts[1].error : undefined
    expect(failure).toBeInstanceOf(ProviderError)
    expect(failure).toMatchObject({
      status: 200,
      code: 'provider_error',
      providerCode: 'server_error',
      message: 'overloaded',
      retryable: false,
    })

    const invalid = await drain(modelStreaming('data: {not json\n\n').stream(request))
    expect(invalid).toHaveLength(1)
    expect(invalid[0]?.type === 'error' && invalid[0].error).toBeInstanceOf(ProviderError)
  })
})

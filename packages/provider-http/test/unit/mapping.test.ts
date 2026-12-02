// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The pure wire mapping: request bodies, SSE chunks to stream parts, error envelopes, retry delays.
import type { ModelRequest } from '@lugos/core'
import { LugosError } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { errorFromResponse, isRetryableStatus, ProviderError } from '../../src/mapping/errors.ts'
import { chatBody } from '../../src/mapping/request.ts'
import { retryDelay } from '../../src/mapping/retry.ts'
import { endOfStream, initialChunkState, readEvent } from '../../src/mapping/stream.ts'

const base: ModelRequest = {
  messages: [],
  tools: [],
  toolChoice: 'auto',
  responseFormat: { type: 'text' },
  signal: new AbortController().signal,
}

describe('chatBody', () => {
  it('maps every message role and part', () => {
    const body = chatBody(
      'm',
      {
        ...base,
        messages: [
          { role: 'system', content: 'Be brief.' },
          {
            role: 'user',
            content: [
              { type: 'text', text: 'a' },
              { type: 'text', text: 'b' },
            ],
          },
          {
            role: 'assistant',
            content: [
              { type: 'text', text: 'Checking.' },
              { type: 'tool-call', callId: 'c1', name: 'f', input: '{"x":1}' },
            ],
          },
          {
            role: 'tool',
            content: [
              { type: 'tool-result', callId: 'c1', name: 'f', kind: 'value', output: { y: 2 } },
              { type: 'tool-result', callId: 'c2', name: 'g', kind: 'error', output: 'boom' },
            ],
          },
          {
            role: 'assistant',
            content: [{ type: 'tool-call', callId: 'c3', name: 'h', input: '{' }],
          },
        ],
      },
      'max_tokens',
    )
    expect(body.messages).toEqual([
      { role: 'system', content: 'Be brief.' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'a' },
          { type: 'text', text: 'b' },
        ],
      },
      {
        role: 'assistant',
        content: 'Checking.',
        tool_calls: [{ id: 'c1', type: 'function', function: { name: 'f', arguments: '{"x":1}' } }],
      },
      { role: 'tool', tool_call_id: 'c1', content: '{"y":2}' },
      { role: 'tool', tool_call_id: 'c2', content: 'boom' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'c3', type: 'function', function: { name: 'h', arguments: '{' } }],
      },
    ])
  })

  it('always streams with usage and omits unset options', () => {
    expect(chatBody('m', base, 'max_tokens')).toEqual({
      model: 'm',
      messages: [],
      stream: true,
      stream_options: { include_usage: true },
    })
  })

  it.each([
    ['auto', 'auto'],
    ['none', 'none'],
    ['required', 'required'],
    [{ type: 'tool', name: 'f' } as const, { type: 'function', function: { name: 'f' } }],
  ] as const)('maps toolChoice %j when tools are present', (choice, wire) => {
    const body = chatBody(
      'm',
      {
        ...base,
        toolChoice: choice,
        tools: [{ name: 'f', description: 'd', inputSchema: { type: 'object' } }],
      },
      'max_tokens',
    )
    expect(body.tool_choice).toEqual(wire)
    expect(body.tools).toEqual([
      {
        type: 'function',
        function: { name: 'f', description: 'd', parameters: { type: 'object' } },
      },
    ])
  })
})

describe('readEvent and endOfStream', () => {
  const chunk = (choices: unknown, usage: unknown = null) => JSON.stringify({ choices, usage })

  it('skips empty deltas and reads [DONE]', () => {
    const first = readEvent(initialChunkState, chunk([{ index: 0, delta: { content: '' } }]), 200)
    expect(first.parts).toEqual([])
    const done = readEvent(first.state, '[DONE]', 200)
    expect(done.state.done).toBe(true)
    expect(endOfStream(done.state)).toEqual([
      { type: 'finish', finishReason: { unified: 'other' } },
    ])
  })

  it.each([
    ['stop', 'stop'],
    ['length', 'length'],
    ['content_filter', 'content-filter'],
    ['tool_calls', 'tool-calls'],
    ['function_call', 'tool-calls'],
    ['error', 'error'],
    ['eos', 'other'],
  ])('maps finish_reason %s to %s', (raw, unified) => {
    const { state } = readEvent(
      initialChunkState,
      chunk([{ index: 0, delta: {}, finish_reason: raw }]),
      200,
    )
    expect(endOfStream(state)).toEqual([{ type: 'finish', finishReason: { unified, raw } }])
  })

  it('keeps a finish reason when the stream ends without [DONE]', () => {
    const { state } = readEvent(
      initialChunkState,
      chunk([{ index: 0, delta: {}, finish_reason: 'length' }], { prompt_tokens: 3 }),
      200,
    )
    expect(endOfStream(state)).toEqual([
      {
        type: 'finish',
        finishReason: { unified: 'length', raw: 'length' },
        usage: { inputTokens: 3 },
      },
    ])
  })

  it('passes an unfinished tool call through unmodified when interrupted', () => {
    const { state } = readEvent(
      initialChunkState,
      chunk([
        {
          index: 0,
          delta: { tool_calls: [{ index: 0, id: 'c', function: { name: 'f', arguments: '{"a' } }] },
        },
      ]),
      200,
    )
    expect(endOfStream(state)).toEqual([
      { type: 'tool-call', callId: 'c', name: 'f', input: '{"a' },
      { type: 'finish', finishReason: { unified: 'interrupted' } },
    ])
  })

  it('starts a new tool call for each new id when deltas carry no index', () => {
    const call = (fragment: unknown) => chunk([{ index: 0, delta: { tool_calls: [fragment] } }])
    const events = [
      call({ id: 'a', function: { name: 'f', arguments: '{"q":1}' } }),
      call({ id: 'b', function: { name: 'g', arguments: '{"q":' } }),
      call({ function: { arguments: '2}' } }),
      chunk([
        {
          index: 0,
          delta: {
            tool_calls: [
              { id: 'c', function: { name: 'h', arguments: '{}' } },
              { id: 'd', function: { name: 'k', arguments: '[' } },
              { function: { arguments: ']' } },
            ],
          },
        },
      ]),
    ]
    const state = events.reduce(
      (current, data) => readEvent(current, data, 200).state,
      initialChunkState,
    )
    expect(endOfStream(state).filter((part) => part.type === 'tool-call')).toEqual([
      { type: 'tool-call', callId: 'a', name: 'f', input: '{"q":1}' },
      { type: 'tool-call', callId: 'b', name: 'g', input: '{"q":2}' },
      { type: 'tool-call', callId: 'c', name: 'h', input: '{}' },
      { type: 'tool-call', callId: 'd', name: 'k', input: '[]' },
    ])
  })

  it('turns an error envelope or invalid data inside the stream into an error part', () => {
    const envelope = readEvent(
      initialChunkState,
      JSON.stringify({ error: { message: 'bad', type: 'server_error', code: null } }),
      200,
    )
    expect(envelope.parts).toHaveLength(1)
    expect(envelope.parts[0]).toMatchObject({
      type: 'error',
      error: {
        status: 200,
        code: 'provider_error',
        providerCode: 'server_error',
        message: 'bad',
        retryable: false,
      },
    })
    const invalid = readEvent(initialChunkState, '{not json', 200)
    expect(invalid.parts[0]?.type).toBe('error')
  })
})

describe('errorFromResponse', () => {
  it('parses the error envelope, the legacy envelope and anything else', () => {
    expect(
      errorFromResponse(429, '{"error":{"message":"slow down","type":"requests","code":"rl"}}'),
    ).toMatchObject({
      status: 429,
      code: 'provider_error',
      providerCode: 'rl',
      message: 'slow down',
      retryable: true,
    })
    expect(
      errorFromResponse(400, '{"object":"error","message":"bad","type":"BadRequest","code":400}'),
    ).toMatchObject({
      status: 400,
      code: 'provider_error',
      providerCode: 'BadRequest',
      message: 'bad',
      retryable: false,
    })
    const plain = errorFromResponse(502, '<html>Bad gateway</html>')
    expect(plain).toBeInstanceOf(ProviderError)
    expect(plain).toMatchObject({ status: 502, message: 'HTTP 502', retryable: true })
    expect(plain).toBeInstanceOf(LugosError)
    expect(plain.code).toBe('provider_error')
    expect(plain.providerCode).toBeUndefined()
  })

  it.each([
    [0, true],
    [400, false],
    [401, false],
    [404, false],
    [408, true],
    [409, true],
    [422, false],
    [429, true],
    [500, true],
    [503, true],
  ])('status %i retryable: %s', (status, retryable) => {
    expect(isRetryableStatus(status)).toBe(retryable)
  })
})

describe('retryDelay', () => {
  it('uses Retry-After seconds up to 60 s', () => {
    expect(retryDelay(0, '2', 0.9)).toBe(2000)
    expect(retryDelay(0, '0.5', 0.9)).toBe(500)
  })

  it('falls back to exponential backoff with jitter', () => {
    expect(retryDelay(0, null, 0)).toBe(500)
    expect(retryDelay(1, null, 0)).toBe(1000)
    expect(retryDelay(1, null, 1)).toBe(750)
    expect(retryDelay(10, null, 0)).toBe(8000)
    expect(retryDelay(0, 'Wed, 21 Oct 2026 07:28:00 GMT', 0)).toBe(500)
    expect(retryDelay(0, '3600', 0)).toBe(500)
  })
})

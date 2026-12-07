// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-RES15 (plan.md, M12; ADR 0015, section 7): routedModel hands each model call to the port the
// caller's choose returns, under the caller's id.
import type { ModelPort, ModelRequest, ModelStreamPart, ToolSpec } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { routedModel } from '../../src/index.ts'

const lookup: ToolSpec = {
  name: 'lookup',
  description: 'Look up an order.',
  inputSchema: { type: 'object' },
}

function request(tools: readonly ToolSpec[]): ModelRequest {
  return {
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
    tools,
    toolChoice: 'auto',
    responseFormat: { type: 'text' },
    signal: new AbortController().signal,
  }
}

async function collect(port: ModelPort, req: ModelRequest) {
  const out: ModelStreamPart[] = []
  for await (const part of port.stream(req)) out.push(part)
  return out
}

describe('FR-RES15: routedModel', () => {
  it('FR-RES15: given routedModel(choose, { id: router:default }) with a choose that picks by request.tools.length, when two model calls stream, then choose receives each request, signal included, the chosen port’s parts are yielded unchanged, and id is router:default', async () => {
    const smallReply: ModelStreamPart[] = [
      { type: 'text-delta', delta: 'small' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ]
    const largeReply: ModelStreamPart[] = [
      { type: 'tool-call', callId: 'c1', name: 'lookup', input: '{}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ]
    const small = fakeModel([smallReply], { id: 'small:model' })
    const large = fakeModel([largeReply], { id: 'large:model' })
    const seen: ModelRequest[] = []
    const router = routedModel(
      (req) => {
        seen.push(req)
        return req.tools.length === 0 ? small : large
      },
      { id: 'router:default' },
    )
    expect(router.id).toBe('router:default')

    const first = request([])
    const second = request([lookup])
    const firstParts = await collect(router, first)
    const secondParts = await collect(router, second)

    expect(seen).toHaveLength(2)
    expect(seen[0]).toBe(first)
    expect(seen[1]).toBe(second)
    expect(seen[1]?.signal).toBe(second.signal)
    expect(firstParts).toEqual(smallReply)
    expect(firstParts[0]).toBe(smallReply[0])
    expect(secondParts).toEqual(largeReply)
    expect(small.requests).toEqual([first])
    expect(large.requests).toEqual([second])
  })

  it('FR-RES15: given a choose that throws, when a model call streams, then the stream rejects with its error and no port is called', async () => {
    const failure = new Error('no route')
    const port = fakeModel([[{ type: 'finish', finishReason: { unified: 'stop' } }]])
    const router = routedModel(
      () => {
        throw failure
      },
      { id: 'router:default' },
    )
    await expect(collect(router, request([]))).rejects.toBe(failure)
    expect(port.requests).toEqual([])
  })
})

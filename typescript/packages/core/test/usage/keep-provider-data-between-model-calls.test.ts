// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: write a model adapter for a provider that returns state the next model call must send
// back unchanged (thinking blocks and their signatures, encrypted reasoning items). The adapter
// streams it as a provider-data part; the core keeps it first in the assistant message, sends it
// back in the history, and never puts it in an event.
// Guide: packages/core/README.md, API surface, `ProviderDataPart`.

import {
  type AgentEvent,
  type AssistantMessage,
  defineAgent,
  type ModelPort,
  type ModelRequest,
  type ModelStreamPart,
  type ProviderDataPart,
  type Tool,
} from '@lugos/core'
import { describe, expect, it } from 'vitest'

function scriptedModel(turns: readonly (readonly ModelStreamPart[])[]) {
  const requests: ModelRequest[] = []
  const model: ModelPort = {
    id: 'acme:thinking',
    async *stream(request) {
      requests.push(request)
      const turn = turns[requests.length - 1]
      if (turn === undefined) throw new Error(`no scripted turn for model call ${requests.length}`)
      yield* turn
    },
  }
  return { model, requests }
}

// `source` names the wire format and provider; an adapter sends back only its own parts.
const thinking: ProviderDataPart = {
  type: 'provider-data',
  source: 'messages/acme',
  data: { signature: 'sig-1' },
}
const reasoning: ProviderDataPart = {
  type: 'provider-data',
  source: 'messages/acme',
  data: { encrypted: 'enc-2' },
}

const lookup: Tool = {
  name: 'lookup',
  description: 'Look a word up.',
  inputSchema: { type: 'object' },
  effect: 'read',
  execute: () => 'a small domestic feline',
}

describe('keep provider data between model calls', () => {
  it('given a reply that starts its text with provider data, when the next model call is made, then its history holds the provider data first in the assistant message, in arrival order, and no event holds it', async () => {
    const { model, requests } = scriptedModel([
      [
        { type: 'text-delta', delta: 'Let me check.' },
        thinking,
        { type: 'tool-call', callId: 'c1', name: 'lookup', input: '{"word":"cat"}' },
        reasoning,
        {
          type: 'finish',
          finishReason: { unified: 'tool-calls' },
          usage: { inputTokens: 10, outputTokens: 5 },
        },
      ],
      [
        { type: 'text-delta', delta: 'A cat is a small feline.' },
        {
          type: 'finish',
          finishReason: { unified: 'stop' },
          usage: { inputTokens: 10, outputTokens: 5 },
        },
      ],
    ])
    const agent = defineAgent({
      name: 'dictionary',
      model,
      tools: [lookup],
      budget: { maxSteps: 2 },
    })

    const events: AgentEvent[] = []
    for await (const event of agent.run('What is a cat?')) events.push(event)

    const reply: AssistantMessage = {
      role: 'assistant',
      content: [
        thinking,
        reasoning,
        { type: 'text', text: 'Let me check.' },
        { type: 'tool-call', callId: 'c1', name: 'lookup', input: '{"word":"cat"}' },
      ],
    }
    expect(requests[1]?.messages[1]).toEqual(reply)
    expect(JSON.stringify(events)).not.toContain('sig-1')
    expect(JSON.stringify(events)).not.toContain('enc-2')
    expect(events.at(-1)).toMatchObject({ type: 'run.finished', stopReason: 'end' })
  })

  it('given provider data that is not JSON (a buggy adapter), when it arrives, then the model call is charged, the run ends with run.error provider_data_invalid and no later part is read into the reply', async () => {
    const { model } = scriptedModel([
      [
        { type: 'provider-data', source: 'messages/acme', data: { budget: Number.NaN } }, // NaN has no JSON form
        { type: 'text-delta', delta: 'A cat is' },
        {
          type: 'finish',
          finishReason: { unified: 'stop' },
          usage: { inputTokens: 10, outputTokens: 5 },
        },
      ],
    ])
    const agent = defineAgent({ name: 'dictionary', model, budget: { maxSteps: 1 } })

    const events: AgentEvent[] = []
    for await (const event of agent.run('What is a cat?')) events.push(event)

    expect(events.slice(-2)).toMatchObject([
      { type: 'usage', usage: { estimated: true } },
      { type: 'run.error', error: { code: 'provider_data_invalid' } },
    ])
    expect(events.some((event) => event.type === 'text.delta')).toBe(false)
  })
})

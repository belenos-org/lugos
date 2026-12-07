// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-CTX11 (ADR 0016, section 6): a `usage` event of the tool phase adds to the agent span's
// totals and to no chat span, and AG-UI maps it to `lugos.usage`.
import { aguiEvents } from '@lugos/ag-ui'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { tracedAgent } from '../../src/index.ts'
import { agentOver, collect, memoryTracing, named, only, reply, tool } from '../support/tracing.ts'

const INPUT = 'gen_ai.usage.input_tokens'
const OUTPUT = 'gen_ai.usage.output_tokens'

describe('FR-CTX11 tool usage in traces and AG-UI', () => {
  it('FR-CTX11: given a run whose tool reports usage, traced by tracedAgent and mapped by @lugos/ag-ui, when it runs, then the agent span gen_ai.usage.input_tokens and output_tokens include the tool usage, no chat span does, and AG-UI emits lugos.usage for it', async () => {
    const tracing = memoryTracing()
    const model = fakeModel(
      [
        reply([], [{ callId: 'call-1', name: 'lookup' }], { inputTokens: 11, outputTokens: 3 }),
        reply(['Found it.'], [], { inputTokens: 20, outputTokens: 7 }),
      ],
      { id: 'prov:mod' },
    )
    const lookup = tool('lookup', (_input, ctx) => {
      ctx.reportUsage?.({ inputTokens: 100, outputTokens: 40 })
      return { ok: true }
    })
    const agent = tracedAgent(agentOver(model, { tools: [lookup] }), { tracer: tracing.tracer })
    const events = await collect(agent.run('Find it.'))
    const spans = await tracing.spans()

    const invoke = only(spans, 'invoke_agent reader')
    expect(invoke.attributes[INPUT]).toBe(131)
    expect(invoke.attributes[OUTPUT]).toBe(50)
    const chats = named(spans, 'chat ')
    expect(chats.map((chat) => [chat.attributes[INPUT], chat.attributes[OUTPUT]]).sort()).toEqual([
      [11, 3],
      [20, 7],
    ])

    const usages = aguiEvents(events, { threadId: 'thread-1', runId: 'run-1' }).flatMap((event) =>
      event.type === 'CUSTOM' && event.name === 'lugos.usage' ? [event.value] : [],
    )
    expect(usages).toEqual([
      { usage: { inputTokens: 11, outputTokens: 3 } },
      { usage: { inputTokens: 100, outputTokens: 40 } },
      { usage: { inputTokens: 20, outputTokens: 7 } },
    ])
  })
})

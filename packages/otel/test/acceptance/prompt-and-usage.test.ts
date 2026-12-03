// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-RES27, FR-RES28 (ADR 0015, otel): the prompt attributes and the usage-detail counts of the
// inference span, checked against the vendored fixtures of `semantic-conventions-genai` v0.1.0.
import type { ReportedUsage } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { tracedAgent } from '../../src/index.ts'
import { CHAT } from '../support/conventions.ts'
import { agentOver, collect, memoryTracing, named, only, reply, tool } from '../support/tracing.ts'
import { USAGE_DETAILS } from '../support/usage-details.ts'

const PROMPT_NAME = 'gen_ai.prompt.name'
const PROMPT_VERSION = 'gen_ai.prompt.version'
const { cacheRead, cacheWrite, reasoning } = USAGE_DETAILS.attributes

/** A run with two model calls and a tool call, traced with `prompt` when it is given. */
async function tracedRun(
  prompt?: { readonly name: string; readonly version: string },
  usages: readonly ReportedUsage[] = [
    { inputTokens: 11, outputTokens: 3 },
    { inputTokens: 20, outputTokens: 7 },
  ],
) {
  const tracing = memoryTracing()
  const [first, second] = usages
  const model = fakeModel(
    [reply([], [{ callId: 'call-1', name: 'lookup' }], first), reply(['Found it.'], [], second)],
    { id: 'prov:mod' },
  )
  const agent = tracedAgent(agentOver(model, { tools: [tool('lookup')] }), {
    tracer: tracing.tracer,
    ...(prompt && { prompt }),
  })
  await collect(agent.run('Find it.'))
  const spans = await tracing.spans()
  const chats = named(spans, 'chat ').sort(
    (a, b) => Number(a.attributes['lugos.step']) - Number(b.attributes['lugos.step']),
  )
  return {
    chats,
    agent: only(spans, 'invoke_agent reader'),
    tool: only(spans, 'execute_tool lookup'),
  }
}

describe('FR-RES27 prompt attributes', () => {
  it("FR-RES27: given tracedAgent with prompt { name: 'triage', version: '7' }, then without it, on a run with two model calls and a tool call, when the run is traced, then each chat span carries gen_ai.prompt.name triage and gen_ai.prompt.version 7, the agent and tool spans carry neither, without the option no span does, and the conventions fixture marks rows 82 and 83 of client-inference.md set", async () => {
    const marks = CHAT.attributes.filter(
      (row) => row.name === PROMPT_NAME || row.name === PROMPT_VERSION,
    )
    expect(marks.map(({ name, line, lugos }) => ({ name, line, lugos }))).toEqual([
      { name: PROMPT_NAME, line: 82, lugos: 'set' },
      { name: PROMPT_VERSION, line: 83, lugos: 'set' },
    ])

    const traced = await tracedRun({ name: 'triage', version: '7' })
    expect(traced.chats).toHaveLength(2)
    for (const chat of traced.chats) {
      expect(chat.attributes[PROMPT_NAME]).toBe('triage')
      expect(chat.attributes[PROMPT_VERSION]).toBe('7')
    }
    for (const span of [traced.agent, traced.tool]) {
      expect(span.attributes[PROMPT_NAME]).toBeUndefined()
      expect(span.attributes[PROMPT_VERSION]).toBeUndefined()
    }

    const plain = await tracedRun()
    for (const span of [...plain.chats, plain.agent, plain.tool]) {
      expect(span.attributes[PROMPT_NAME]).toBeUndefined()
      expect(span.attributes[PROMPT_VERSION]).toBeUndefined()
    }
  })
})

describe('FR-RES28 usage-detail attributes', () => {
  it('FR-RES28: given a run whose first model call reports cachedInputTokens 30, cacheWriteInputTokens 0 and reasoningTokens 7 and whose second reports none, when it is traced, then the first chat span carries gen_ai.usage.cache_read.input_tokens 30 and gen_ai.usage.reasoning.output_tokens 7 and no cache_write (zero), the second none of the three, the input and output token counts are unchanged, and the agent span carries only those two usage attributes, the names coming from the v0.1.0 fixture', async () => {
    expect([cacheRead.line, cacheWrite.line, reasoning.line]).toEqual([106, 107, 113])
    expect(USAGE_DETAILS.file).toBe('docs/gen-ai/client-inference.md')

    const { chats, agent } = await tracedRun(undefined, [
      {
        inputTokens: 40,
        outputTokens: 12,
        cachedInputTokens: 30,
        cacheWriteInputTokens: 0,
        reasoningTokens: 7,
      },
      { inputTokens: 20, outputTokens: 5 },
    ])
    const [first, second] = chats
    if (first === undefined || second === undefined) throw new Error('two chat spans expected')

    expect(first.attributes[cacheRead.name]).toBe(30)
    expect(first.attributes[reasoning.name]).toBe(7)
    expect(first.attributes[cacheWrite.name]).toBeUndefined()
    for (const detail of [cacheRead, cacheWrite, reasoning]) {
      expect(second.attributes[detail.name]).toBeUndefined()
    }
    expect(first.attributes).toMatchObject({
      'gen_ai.usage.input_tokens': 40,
      'gen_ai.usage.output_tokens': 12,
    })
    expect(second.attributes).toMatchObject({
      'gen_ai.usage.input_tokens': 20,
      'gen_ai.usage.output_tokens': 5,
    })

    const usageKeys = Object.keys(agent.attributes).filter((key) => key.startsWith('gen_ai.usage.'))
    expect(usageKeys.sort()).toEqual(['gen_ai.usage.input_tokens', 'gen_ai.usage.output_tokens'])
    expect(agent.attributes).toMatchObject({
      'gen_ai.usage.input_tokens': 60,
      'gen_ai.usage.output_tokens': 17,
    })
  })
})

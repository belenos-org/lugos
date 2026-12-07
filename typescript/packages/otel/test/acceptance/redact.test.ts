// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-CTX17 (plan.md, M13; ADR 0016, section 9): with content 'span', the caller's `redact` is
// applied at the four sites where content is recorded; with content 'none' it is never called.
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { type RedactWhere, type TraceOptions, tracedAgent } from '../../src/index.ts'
import { agentOver, memoryTracing, only, reply, tool } from '../support/tracing.ts'

const MARK = 'K-7731'
const CONTENT = [
  'gen_ai.input.messages',
  'gen_ai.output.messages',
  'gen_ai.tool.call.arguments',
  'gen_ai.tool.call.result',
]

async function traced(options: Omit<TraceOptions, 'tracer'>) {
  const tracing = memoryTracing()
  const model = fakeModel([
    reply([], [{ callId: 'c1', name: 'lookup', input: JSON.stringify({ [MARK]: [MARK, 2] }) }]),
    reply([`Order ${MARK} has shipped.`]),
  ])
  const lookup = tool('lookup', () => ({ order: MARK, shipped: true }))
  const agent = tracedAgent(agentOver(model, { tools: [lookup] }), {
    tracer: tracing.tracer,
    ...options,
  })
  const result = await agent.run(`Where is ${MARK}?`).result
  expect(result.stopReason).toBe('end')
  const spans = await tracing.spans()
  return {
    run: only(spans, 'invoke_agent reader').attributes,
    tool: only(spans, 'execute_tool lookup').attributes,
  }
}

describe('redact in traces', () => {
  it("FR-CTX17: given tracedAgent with content 'span' and redact, then content 'none' and redact, then content 'span' with no redact, when a run whose input, tool call, tool result and output hold a marker is traced, then with redact the four content attributes hold the marker replaced and redact received 'user', 'tool.arguments', 'tool.result' and 'assistant'; with content 'none' redact is never called and no content attribute is set; with no redact the attributes are as before", async () => {
    const where: RedactWhere[] = []
    const redact = (text: string, at: RedactWhere) => {
      where.push(at)
      return text.replaceAll(MARK, '[id]')
    }

    const redacted = await traced({ content: 'span', redact })
    expect(redacted.run['gen_ai.input.messages']).toEqual([
      { role: 'user', parts: [{ type: 'text', content: 'Where is [id]?' }] },
    ])
    expect(redacted.run['gen_ai.output.messages']).toEqual([
      { role: 'assistant', parts: [{ type: 'text', content: 'Order [id] has shipped.' }] },
    ])
    // Leaf by leaf: the object key is kept, numbers too.
    expect(redacted.tool['gen_ai.tool.call.arguments']).toEqual({ [MARK]: ['[id]', 2] })
    expect(redacted.tool['gen_ai.tool.call.result']).toEqual({ order: '[id]', shipped: true })
    expect([...new Set(where)].sort()).toEqual(
      ['assistant', 'tool.arguments', 'tool.result', 'user'].sort(),
    )

    where.length = 0
    const quiet = await traced({ content: 'none', redact })
    expect(where).toEqual([])
    for (const key of CONTENT) {
      expect(quiet.run[key]).toBeUndefined()
      expect(quiet.tool[key]).toBeUndefined()
    }

    const raw = await traced({ content: 'span' })
    expect(raw.run['gen_ai.input.messages']).toEqual([
      { role: 'user', parts: [{ type: 'text', content: `Where is ${MARK}?` }] },
    ])
    expect(raw.run['gen_ai.output.messages']).toEqual([
      { role: 'assistant', parts: [{ type: 'text', content: `Order ${MARK} has shipped.` }] },
    ])
    expect(raw.tool['gen_ai.tool.call.arguments']).toEqual({ [MARK]: [MARK, 2] })
    expect(raw.tool['gen_ai.tool.call.result']).toEqual({ order: MARK, shipped: true })
  })
})

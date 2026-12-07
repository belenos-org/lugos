// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-CTX16 (plan.md, M13; ADR 0016, section 9): redaction applies the caller's function to the
// untrusted texts of the prepared request, string leaf by string leaf, and to nothing else.
import { defineAgent, type Message, type Middleware, type ModelStreamPart } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { type RedactWhere, redaction, redactMessages } from '../../src/index.ts'

const MARK = 'K-7731'

describe('redaction', () => {
  it("FR-CTX16: given redaction(redact) with a redact that replaces a marker and records where, and a transcript holding the marker in the system message, user text, assistant text, a tool call's input (as a string leaf and as an object key), a tool result's output, provider data and a tool description, when the request is prepared, then the model receives the marker replaced in user text, assistant text, the tool call's string leaf (its input still valid JSON) and the tool result; the system message, the object key, provider data and the tool spec are unchanged; state.messages still holds the marker; redactMessages gives the same messages", async () => {
    const where: RedactWhere[] = []
    const redact = (text: string, at: RedactWhere) => {
      if (text.includes(MARK)) where.push(at)
      return text.replaceAll(MARK, '[id]')
    }
    const first: ModelStreamPart[] = [
      { type: 'provider-data', source: 'test', data: { note: MARK } },
      { type: 'text-delta', delta: `Looking up ${MARK}.` },
      {
        type: 'tool-call',
        callId: 'c1',
        name: 'lookup',
        input: JSON.stringify({ [MARK]: { id: MARK, count: 2, open: true } }),
      },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ]
    const last: ModelStreamPart[] = [
      { type: 'text-delta', delta: 'Done.' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ]
    const model = fakeModel([first, last])
    const transcripts: (readonly Message[])[] = []
    const recorder: Middleware = {
      beforeModel: (ctx) => {
        transcripts.push(ctx.messages)
        return { kind: 'proceed' }
      },
    }
    const agent = defineAgent({
      name: 'support',
      instructions: `Never repeat ${MARK}.`,
      model,
      tools: [
        {
          name: 'lookup',
          description: `Looks up an order such as ${MARK}.`,
          inputSchema: { type: 'object' },
          effect: 'read',
          execute: () => ({ order: MARK, items: [MARK, 3] }),
        },
      ],
      middleware: [recorder, redaction(redact)],
      budget: { maxSteps: 2 },
    })

    const result = await agent.run(`Where is order ${MARK}?`).result
    expect(result.stopReason).toBe('end')

    const sent = model.requests[1]?.messages
    expect(sent).toEqual([
      { role: 'system', content: `Never repeat ${MARK}.` },
      { role: 'user', content: [{ type: 'text', text: 'Where is order [id]?' }] },
      {
        role: 'assistant',
        content: [
          { type: 'provider-data', source: 'test', data: { note: MARK } },
          { type: 'text', text: 'Looking up [id].' },
          {
            type: 'tool-call',
            callId: 'c1',
            name: 'lookup',
            input: JSON.stringify({ [MARK]: { id: '[id]', count: 2, open: true } }),
          },
        ],
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            callId: 'c1',
            name: 'lookup',
            kind: 'value',
            output: { order: '[id]', items: ['[id]', 3] },
          },
        ],
      },
    ])
    expect(model.requests[1]?.tools).toEqual([
      {
        name: 'lookup',
        description: `Looks up an order such as ${MARK}.`,
        inputSchema: { type: 'object' },
      },
    ])
    expect([...new Set(where)].sort()).toEqual(
      ['assistant', 'tool.arguments', 'tool.result', 'user'].sort(),
    )

    const transcript = transcripts[1] ?? []
    expect(JSON.stringify(transcript.slice(1))).toContain(`order ${MARK}?`)
    expect(JSON.stringify(transcript)).toContain(`"order":"${MARK}"`)
    expect(redactMessages(transcript, redact)).toEqual(sent)
  })

  it('given a tool call whose input is not JSON, when redactMessages walks it, then the input is redacted as one text', () => {
    const messages: Message[] = [
      {
        role: 'assistant',
        content: [{ type: 'tool-call', callId: 'c1', name: 'lookup', input: `{${MARK}` }],
      },
    ]
    expect(redactMessages(messages, (text) => text.replaceAll(MARK, '[id]'))).toEqual([
      {
        role: 'assistant',
        content: [{ type: 'tool-call', callId: 'c1', name: 'lookup', input: '{[id]' }],
      },
    ])
  })
})

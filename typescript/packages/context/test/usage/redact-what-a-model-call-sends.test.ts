// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: keep personal data out of what a model call sends, with your own redaction function,
// while the run's transcript keeps the original.
// Guide: docs/guides/context.md, "The steps" and "Failure cases".

import { type Redact, type RedactWhere, redaction, redactMessages } from '@lugos/context'
import { defineAgent, type Message, type ModelStreamPart } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, expectTypeOf, it } from 'vitest'

// Your detector: lugos ships none. Here, any e-mail address.
const redact: Redact = (text) => text.replaceAll(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]')

describe('redact what a model call sends', () => {
  it('given an agent with redaction(redact) as its last middleware and a user message holding an e-mail address, when the run makes its model calls, then the model receives the address replaced in the user text and in the tool result, and the run result keeps the original answer', async () => {
    const ask: ModelStreamPart[] = [
      { type: 'tool-call', callId: 'c1', name: 'customer', input: '{"id":"42"}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ]
    const answer: ModelStreamPart[] = [
      { type: 'text-delta', delta: 'Your account is active.' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ]
    const model = fakeModel([ask, answer])
    const agent = defineAgent({
      name: 'support',
      instructions: 'Answer account questions.',
      model,
      tools: [
        {
          name: 'customer',
          description: 'Reads a customer record.',
          inputSchema: { type: 'object' },
          effect: 'read',
          execute: () => ({ id: '42', email: 'ada@example.org', status: 'active' }),
        },
      ],
      middleware: [redaction(redact)],
      budget: { maxSteps: 2 },
    })

    const result = await agent.run('I am ada@example.org, is my account active?').result

    expect(result.output).toBe('Your account is active.')
    const sent = JSON.stringify(model.requests[1]?.messages)
    expect(sent).not.toContain('ada@example.org')
    expect(sent).toContain('I am [email], is my account active?')
    expect(sent).toContain('"email":"[email]"')
    // The system message is your own instructions: it is never redacted.
    expect(model.requests[1]?.messages[0]).toEqual({
      role: 'system',
      content: 'Answer account questions.',
    })
  })

  it("given a transcript for your own summarizer, when redactMessages walks it, then each text is redacted with where it comes from, and a tool call's input stays valid JSON", () => {
    const seen: RedactWhere[] = []
    const transcript: Message[] = [
      { role: 'user', content: [{ type: 'text', text: 'Mail bob@example.org.' }] },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Sending.' },
          { type: 'tool-call', callId: 'c1', name: 'send', input: '{"to":"bob@example.org"}' },
        ],
      },
      {
        role: 'tool',
        content: [
          { type: 'tool-result', callId: 'c1', name: 'send', kind: 'value', output: 'sent' },
        ],
      },
    ]

    const redacted = redactMessages(transcript, (text, where) => {
      seen.push(where)
      return redact(text, where)
    })

    expect(redacted[0]).toEqual({
      role: 'user',
      content: [{ type: 'text', text: 'Mail [email].' }],
    })
    expect(redacted[1]?.content[1]).toEqual({
      type: 'tool-call',
      callId: 'c1',
      name: 'send',
      input: '{"to":"[email]"}',
    })
    expect(seen).toEqual(['user', 'assistant', 'tool.arguments', 'tool.result'])
    expectTypeOf(redact).toEqualTypeOf<(text: string, where: RedactWhere) => string>()
  })
})

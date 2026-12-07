// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: ask the user to fill a form from the page. A tool that returns `toolElicitation(form,
// carry)` from `execute` (or one that declares `elicitation`, such as `askTool` of @lugos/hitl)
// pauses the run with an elicitation request; the client reads it as an
// interrupt with reason `elicitation`, the form in `metadata.lugos.requestedSchema`, and a
// `responseSchema` describing the whole answer it sends back, MCP's `ElicitResult`. The README
// describes the mapping (packages/ag-ui/README.md, "The mapping"); the form never asks for
// passwords, keys or payment credentials ("What reaches the browser"). The `carry` is server
// state: it comes back to the tool with the answer and never reaches a frame.
import { aguiHandler, type InterruptEvent } from '@lugos/ag-ui'
import { defineAgent, type JsonValue, type Tool, toolElicitation } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

const contactForm = {
  type: 'object',
  properties: {
    email: { type: 'string', format: 'email', title: 'Email' },
    topic: { type: 'string', enum: ['billing', 'access'] },
  },
  required: ['email', 'topic'],
}

/** The server state each ask carried, as the tool received it back with the answer. */
const carried: JsonValue[] = []

/**
 * Asks the user for a reply address, keeping the ticket it is about as server state; run again
 * with the answer, it returns what the user gave.
 */
const askContact: Tool = {
  name: 'ask_contact',
  description: 'Asks the user how to reply.',
  inputSchema: { type: 'object' },
  effect: 'read',
  execute: (_input, ctx) => {
    if (ctx.answer === undefined) {
      return toolElicitation(
        { message: 'Which address should we reply to?', requestedSchema: contactForm },
        { ticket: 'TICKET-CARRY-7' },
      )
    }
    carried.push(ctx.carry ?? null)
    return { action: 'accept', content: ctx.answer }
  },
}

type Frame = { type: string; [key: string]: unknown }

const posted = (body: object) =>
  new Request('http://localhost/agents/support/runs', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ threadId: 'thread-1', messages: [], ...body }),
  })

const framesOf = async (response: Response): Promise<Frame[]> =>
  (await response.text())
    .split('\n\n')
    .filter((frame) => frame.startsWith('data: '))
    .map((frame) => JSON.parse(frame.slice('data: '.length)))

describe('asking the user to fill a form', () => {
  it('given an agent whose tool asks for a contact form, when the run is served, then RUN_FINISHED carries one elicitation interrupt with the message, the form and a responseSchema for the answer, and never the carried state; and the answer the page sends back reaches the tool with its carried state', async () => {
    const model = fakeModel([
      [
        { type: 'tool-call', callId: 'call-ask', name: 'ask_contact', input: '{}' },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
      [
        { type: 'text-delta', delta: 'We will reply to ada@example.org.' },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
    ])
    const asked: InterruptEvent[] = []
    const handle = aguiHandler({
      agent: defineAgent({ name: 'support', model, tools: [askContact], budget: { maxSteps: 4 } }),
      start: () => ({ input: 'I cannot sign in.' }),
      interrupts: (events) => {
        asked.push(...events)
        return Object.fromEntries(
          events.map((event) => [
            event.request.requestId,
            { expiresAt: '2200-01-01T00:00:00.000Z' },
          ]),
        )
      },
      // The page answers with an ElicitResult; an accepted form approves with its content.
      resume: ({ body }) => {
        const [entry] = body.resume ?? []
        const [event] = asked
        const payload = entry?.payload
        if (event === undefined || typeof payload !== 'object' || payload === null) {
          return new Response(null, { status: 400 })
        }
        // Client input is untrusted: check the form against what it asked for.
        const content = 'content' in payload ? payload.content : undefined
        const form =
          typeof content === 'object' &&
          content !== null &&
          'email' in content &&
          'topic' in content
            ? { email: String(content.email), topic: String(content.topic) }
            : undefined
        const accepted = 'action' in payload && payload.action === 'accept' && form !== undefined
        return {
          resume: event.state,
          approvals: {
            [event.request.requestId]: accepted
              ? { answer: 'approved', content: form }
              : { answer: 'denied', action: 'decline' },
          },
        }
      },
    })

    const paused = await framesOf(await handle(posted({ runId: 'run-1' })))

    // The carried state stays on the server.
    expect(JSON.stringify(paused)).not.toContain('TICKET-CARRY-7')

    const requestId = asked[0]?.request.requestId
    expect(paused.at(-1)).toEqual({
      type: 'RUN_FINISHED',
      threadId: 'thread-1',
      runId: 'run-1',
      outcome: {
        type: 'interrupt',
        interrupts: [
          {
            id: requestId,
            reason: 'elicitation',
            message: 'Which address should we reply to?',
            toolCallId: 'call-ask',
            // A generic client builds its answer from this schema, and lugos accepts it.
            responseSchema: {
              oneOf: [
                {
                  type: 'object',
                  properties: { action: { const: 'accept' }, content: contactForm },
                  required: ['action', 'content'],
                  additionalProperties: false,
                },
                {
                  type: 'object',
                  properties: { action: { enum: ['decline', 'cancel'] } },
                  required: ['action'],
                  additionalProperties: false,
                },
              ],
            },
            expiresAt: '2200-01-01T00:00:00.000Z',
            metadata: { lugos: { effect: 'read', requestedSchema: contactForm } },
          },
        ],
      },
      metadata: { lugos: { stopReason: 'interrupted' } },
    })

    const answered = await framesOf(
      await handle(
        posted({
          runId: 'run-2',
          resume: [
            {
              interruptId: requestId,
              status: 'resolved',
              payload: { action: 'accept', content: { email: 'ada@example.org', topic: 'access' } },
            },
          ],
        }),
      ),
    )

    expect(answered.find((frame) => frame.type === 'TOOL_CALL_RESULT')).toMatchObject({
      toolCallId: 'call-ask',
      content: JSON.stringify({
        action: 'accept',
        content: { email: 'ada@example.org', topic: 'access' },
      }),
    })
    expect(answered.at(-1)).toMatchObject({ result: 'We will reply to ada@example.org.' })
    expect(carried).toEqual([{ ticket: 'TICKET-CARRY-7' }])
    expect(JSON.stringify(answered)).not.toContain('TICKET-CARRY-7')
  })
})

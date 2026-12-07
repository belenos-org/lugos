// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The elicitation interrupt (ADR 0007, section 4): FR-ASK5, through the package's entry point
// and the official client. The interrupt expires in 2200, since the client compares with real
// time.
import { describe, expect, it } from 'vitest'
import { type AguiRequestContext, aguiHandler, type InterruptEvent } from '../../src/index.ts'
import { runRecorded } from '../support/client.ts'
import { ask, reply, scripted } from '../support/runs.ts'

const IDS = { threadId: 't1', runId: 'r1' }
const EXPIRES_AT = '2200-01-02T00:00:00.000Z'

const REQUESTED_SCHEMA = {
  type: 'object',
  properties: {
    email: { type: 'string', format: 'email', title: 'Email' },
    topic: { type: 'string', enum: ['billing', 'access'] },
    urgent: { type: 'boolean', default: false },
  },
  required: ['email', 'topic'],
}
const INPUT = { message: 'Which address should we reply to?', requestedSchema: REQUESTED_SCHEMA }

describe('FR-ASK5', () => {
  it("FR-ASK5: given an agent whose ask call interrupts, served with an interrupts hook that records its arguments and gives an expiresAt, when the client runs it, then the hook receives the interrupt events and the request context (request, body) of that AG-UI run; RUN_FINISHED has outcome interrupt with one interrupt { id, reason: 'elicitation', message, toolCallId, responseSchema, expiresAt }: id is the requestId; message equals the input's message; responseSchema is the oneOf of ADR 0007, section 4, whose accept branch's content equals the input's requestedSchema; metadata.lugos.requestedSchema equals it too; each event passes the schema; the client completes the stream", async () => {
    const { agent } = scripted(
      [reply([], [{ callId: 'call-ask', name: 'ask', input: JSON.stringify(INPUT) }])],
      { tools: [ask()] },
    )
    const seen: { events: readonly InterruptEvent[]; ctx: AguiRequestContext | undefined }[] = []
    const handler = aguiHandler({
      agent,
      start: () => ({ input: 'Question' }),
      interrupts: (events, ctx) => {
        seen.push({ events, ctx })
        return Object.fromEntries(
          events.map((event) => [event.request.requestId, { expiresAt: EXPIRES_AT }]),
        )
      },
    })

    const { client, requests, frames } = await runRecorded(handler, IDS)

    expect(seen).toHaveLength(1)
    const [{ events, ctx } = { events: [], ctx: undefined }] = seen
    expect(events.map((event) => event.request.elicitation)).toEqual([INPUT])
    expect(ctx?.request).toBe(requests[0])
    expect(ctx?.body).toMatchObject({
      threadId: 't1',
      runId: 'r1',
      messages: [{ role: 'user', content: 'Hello' }],
    })

    const requestId = events[0]?.request.requestId
    const interrupt = {
      id: requestId,
      reason: 'elicitation',
      message: INPUT.message,
      toolCallId: 'call-ask',
      responseSchema: {
        oneOf: [
          {
            type: 'object',
            properties: { action: { const: 'accept' }, content: REQUESTED_SCHEMA },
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
      expiresAt: EXPIRES_AT,
      metadata: { lugos: { effect: 'read', requestedSchema: REQUESTED_SCHEMA } },
    }
    const last = frames.at(-1)
    expect(last).toMatchObject({
      type: 'RUN_FINISHED',
      metadata: { lugos: { stopReason: 'interrupted' } },
    })
    expect(last?.type === 'RUN_FINISHED' && last.outcome).toEqual({
      type: 'interrupt',
      interrupts: [interrupt],
    })
    expect(client.events.map((event) => event.type)).toEqual(frames.map((frame) => frame.type))
    expect(client.events.at(-1)).toMatchObject({ outcome: { interrupts: [interrupt] } })
  })
})

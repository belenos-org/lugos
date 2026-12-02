// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A returned ask's `carry` is server state (ADR 0010, section 4): FR-MI5. Every body the plugin
// sends, its AG-UI frames, its queue and its resumes, is read as text and searched for a canary
// that only the carry holds, while the stored run state and the re-run tool show it is there.
import { type JsonValue, type Tool, toolElicitation } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { type App, clientFor, ORIGIN, rawRequest, resumeBody } from '../support/client.ts'
import {
  CONTENT,
  type Ctx,
  callTurn,
  DAY,
  FORM,
  FUTURE,
  framesOf,
  harness,
  resolved,
  textTurn,
} from '../support/runs.ts'

/** A string that only the carry of each ask holds. */
const CANARY = 'canary-3f9c1e7a-carry-must-stay-on-the-server'

/** The `responseSchema` of an elicitation interrupt for `FORM` (ADR 0007, section 4). */
const RESPONSE_SCHEMA = {
  oneOf: [
    {
      type: 'object',
      properties: { action: { const: 'accept' }, content: FORM },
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
}

/** What an asking tool saw when it ran again: its answer and its carry. */
type Seen = { readonly name: string; readonly answer: unknown; readonly carry: unknown }

/**
 * An `external` tool that returns an ask with `FORM` and a carry holding `CANARY`, and, run again
 * with the answer, records what it got and returns a value free of the canary.
 */
function askingTool(name: string, seen: Seen[]): Tool<unknown, Ctx> {
  return {
    name,
    description: `Asks the user, then runs ${name}.`,
    inputSchema: { type: 'object' },
    effect: 'external',
    execute(_input, ctx) {
      if (ctx.answer === undefined) {
        const carry: JsonValue = { requestState: CANARY, round: 1 }
        return toolElicitation({ message: `Which book for ${name}?`, requestedSchema: FORM }, carry)
      }
      seen.push({ name, answer: ctx.answer, carry: ctx.carry })
      return { done: name }
    },
  }
}

/** The elicitation interrupt of ADR 0007 for the ask of `name`, recorded as `id`. */
const interruptOf = (name: string, id: string | undefined) => ({
  id,
  reason: 'elicitation',
  message: `Which book for ${name}?`,
  toolCallId: `call-${name}`,
  responseSchema: RESPONSE_SCHEMA,
  expiresAt: new Date(FUTURE + DAY).toISOString(),
  metadata: { lugos: { effect: 'external', requestedSchema: FORM } },
})

describe('FR-MI5', () => {
  it('FR-MI5: given @lugos/ag-ui and @lugos/elysia served with a run interrupted by returned asks whose carry holds a canary string, when the official client runs it and the Elysia plugin lists the requests (GET /approvals) and answers them through a partial then a final resume, then no AG-UI frame and no Elysia response body contains the canary, while the stored run state holds it and the re-run tools receive it as ctx.carry; and each interrupt is the elicitation interrupt of ADR 0007', async () => {
    const seen: Seen[] = []
    const h = harness({
      tools: [],
      extra: [askingTool('lookup', seen), askingTool('confirm', seen)],
    })
    h.policy.canAnswer = () => true
    const bodies: string[] = []
    const tapped: App = {
      async handle(request) {
        const response = await h.app.handle(request)
        const text = await response.text()
        bodies.push(text)
        return new Response(text, { status: response.status, headers: response.headers })
      },
    }
    const queue = async () => {
      const response = await tapped.handle(
        new Request(`${ORIGIN}/approvals`, { headers: { 'x-actor': 'author' } }),
      )
      expect(response.status).toBe(200)
      const listed: unknown = await response.json()
      return Array.isArray(listed) ? listed : []
    }
    const resume = (runId: string, entries: readonly unknown[]) =>
      tapped.handle(
        rawRequest('/agents/writer/runs', resumeBody(runId, entries), { actor: 'author' }),
      )
    const accept = { action: 'accept', content: CONTENT }

    h.next(callTurn({ name: 'lookup', input: {} }, { name: 'confirm', input: {} }))
    const client = clientFor(tapped, 'writer', { headers: { 'x-actor': 'author' } })
    const first = await client.run({ runId: 'r1' })
    expect(JSON.stringify(h.store.toJSON())).toContain(CANARY)
    const ids = Object.fromEntries(h.records().map((record) => [record.toolName, record.requestId]))
    expect(first.at(-1)?.type).toBe('RUN_FINISHED')
    expect(first.at(-1)?.outcome).toEqual({
      type: 'interrupt',
      interrupts: [interruptOf('lookup', ids.lookup), interruptOf('confirm', ids.confirm)],
    })

    const listed = await queue()
    expect(listed.map((record) => [record.toolName, record.elicitation])).toEqual([
      ['lookup', { message: 'Which book for lookup?', requestedSchema: FORM }],
      ['confirm', { message: 'Which book for confirm?', requestedSchema: FORM }],
    ])

    const partial = await framesOf(await resume('r2', [resolved(ids.lookup ?? '', accept)]))
    expect(partial.finished?.outcome).toEqual({
      type: 'interrupt',
      interrupts: [interruptOf('confirm', ids.confirm)],
    })
    expect((await queue()).map((record) => record.toolName)).toEqual(['confirm'])

    h.next(textTurn('Done.'))
    const final = await framesOf(await resume('r3', [resolved(ids.confirm ?? '', accept)]))
    expect(final.finished).toMatchObject({ outcome: { type: 'success' } })
    expect(seen).toEqual(
      ['lookup', 'confirm'].map((name) => ({
        name,
        answer: CONTENT,
        carry: { requestState: CANARY, round: 1 },
      })),
    )
    expect(await queue()).toEqual([])

    expect(bodies).toHaveLength(6)
    expect(bodies.filter((body) => body.includes(CANARY))).toEqual([])
  })
})

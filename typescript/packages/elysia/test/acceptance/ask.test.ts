// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Elicitation through the plugin (ADR 0007, section 4): FR-ASK6, FR-ASK7 and FR-ASK9. An `ask`
// call interrupts; its asker answers with MCP's `ElicitResult` through a resume, and every
// invalid or foreign answer is refused before anything is written or claimed.
import { buildResumeArray } from '@ag-ui/client'
import type { InterruptEvent } from '@lugos/ag-ui'
import { describe, expect, it } from 'vitest'
import { clientFor, newRunBody, rawRequest } from '../support/client.ts'
import {
  ASK,
  CONTENT,
  callTurn,
  DAY,
  FORM,
  framesOf,
  harness,
  resolved,
  toolResultsSeen,
} from '../support/runs.ts'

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

const ANSWER = { text: 'Two paper copies of Dune.' }

/** The pending records of `h`, by tool name, with their run ids. */
function byTool(records: readonly { readonly toolName?: string; readonly requestId: string }[]) {
  return Object.fromEntries(records.map((record) => [record.toolName, record.requestId]))
}

describe('FR-ASK6', () => {
  it("FR-ASK6: given the plugin with approvals (memory store, fixed clock at 2200-01-01, canAnswer true) and an agent with askTool() and endOn: 'answer'; a run interrupted by ask; a run interrupted by a tool approval; a run whose reply calls ask and a tool that needs approval, when the client resumes the first, as its asker, with { action: 'accept', content } valid against the schema; raw resumes send a bare content object, content with a wrong type, a missing required property, an extra property, a value outside an enum, and an { answer: 'approved' } payload; and, for the approval request, { action: 'accept', content }; the third run is resumed with an answer to its approval request only, then the valid resume runs ask once, the model receives { action: 'accept', content }, and the run ends with success and the answer value as result; each invalid resume gets 400; the records stay pending, the runs are not claimed and no tool runs; the partial resume streams an interrupt outcome listing the pending elicitation with reason: 'elicitation' and its responseSchema", async () => {
    const h = harness({ ask: true })
    h.policy.canAnswer = () => true
    const client = clientFor(h.app, 'writer', { headers: { 'x-actor': 'author' } })

    h.next(callTurn({ name: 'ask', input: ASK }))
    const first = await client.run({ runId: 'r1' })
    expect(first.at(-1)).toMatchObject({
      type: 'RUN_FINISHED',
      outcome: { type: 'interrupt', interrupts: [{ reason: 'elicitation' }] },
    })
    h.next(callTurn({ name: 'publish', input: { text: 'draft' } }))
    await h.newRun('r2')
    const { ask, publish } = byTool(h.records())

    const accept = (content: unknown) => ({ action: 'accept', content })
    const invalid = [
      [ask, CONTENT],
      [ask, accept({ ...CONTENT, copies: '2' })],
      [ask, accept({ copies: 2 })],
      [ask, accept({ ...CONTENT, note: 'extra' })],
      [ask, accept({ ...CONTENT, format: 'scroll' })],
      [ask, { answer: 'approved' }],
      [publish, accept(CONTENT)],
    ] as const
    const statuses: number[] = []
    for (const [id, payload] of invalid) {
      const actor = id === ask ? 'author' : 'editor'
      statuses.push((await h.resume([resolved(id ?? '', payload)], { actor })).status)
    }
    expect(statuses).toEqual(invalid.map(() => 400))
    expect(h.records().map((record) => record.status)).toEqual(['pending', 'pending'])
    expect(h.store.toJSON().runs.map((run) => run.claimed)).toEqual([false, false])
    expect(h.log.started).toEqual([])

    const resumed = h.next(callTurn({ name: 'answer', input: ANSWER }))
    const second = await client.run({
      runId: 'r1b',
      resume: buildResumeArray(client.agent.pendingInterrupts, {
        [ask ?? '']: { status: 'resolved', payload: accept(CONTENT) },
      }),
    })
    expect(h.log.started).toEqual(['ask'])
    expect(toolResultsSeen(resumed)['call-ask']).toEqual({
      kind: 'value',
      output: { action: 'accept', content: CONTENT },
    })
    expect(second.at(-1)).toMatchObject({
      type: 'RUN_FINISHED',
      outcome: { type: 'success' },
      result: ANSWER,
    })

    h.next(callTurn({ name: 'ask', input: ASK }, { name: 'publish', input: { text: 'draft' } }))
    await h.newRun('r3')
    const third = h.records().slice(-2)
    const thirdIds = byTool(third)
    const partial = await framesOf(await h.resume([resolved(thirdIds.publish ?? '')]))
    expect(partial.finished).toMatchObject({
      outcome: {
        type: 'interrupt',
        interrupts: [{ id: thirdIds.ask, reason: 'elicitation', responseSchema: RESPONSE_SCHEMA }],
      },
    })
    expect(h.log.started).toEqual(['ask'])
  })
})

describe('FR-ASK7', () => {
  it("FR-ASK7: given the run of FR-ASK6 interrupted by ask, when its asker resumes it with { action: 'decline' }, with { action: 'cancel' } and with status cancelled, then each resume runs; the model receives a denied result with message declined, cancelled and cancelled; the records are denied with action decline, cancel and cancel and those reasons; ask's execute never runs", async () => {
    const h = harness({ ask: true })
    h.policy.canAnswer = () => true
    const entries = [
      (id: string) => resolved(id, { action: 'decline' }),
      (id: string) => resolved(id, { action: 'cancel' }),
      (interruptId: string) => ({ interruptId, status: 'cancelled' }),
    ]
    const seen: unknown[] = []
    const outcomes: unknown[] = []
    for (const [index, entry] of entries.entries()) {
      h.next(callTurn({ name: 'ask', input: ASK }))
      const [interrupt] = (await h.newRun(`r${index}`)).interrupts
      const model = h.next(callTurn({ name: 'answer', input: ANSWER }))
      const resumed = await framesOf(
        await h.resume([entry(interrupt?.id ?? '')], { actor: 'author' }),
      )
      outcomes.push(resumed.finished)
      seen.push(toolResultsSeen(model)['call-ask'])
    }
    expect(outcomes).toEqual(
      entries.map(() => expect.objectContaining({ outcome: { type: 'success' } })),
    )
    expect(seen).toEqual(
      ['declined', 'cancelled', 'cancelled'].map((message) => ({
        kind: 'denied',
        output: { code: 'denied', message },
      })),
    )
    expect(h.records().map(({ status, action, reason }) => ({ status, action, reason }))).toEqual([
      { status: 'denied', action: 'decline', reason: 'declined' },
      { status: 'denied', action: 'cancel', reason: 'cancelled' },
      { status: 'denied', action: 'cancel', reason: 'cancelled' },
    ])
    expect(h.log.started).toEqual([])
  })
})

describe('FR-ASK9', () => {
  it("FR-ASK9: given the plugin with approvals whose actor hook reads a request header, whose assign records its arguments and returns ['editor'], and whose canAnswer always returns true; alice runs an agent whose reply calls ask and a write tool that needs approval; a second app, the same but with an actor hook that returns a 401 Response, when the run interrupts; raw resumes answer the elicitation as bob, then as alice; in the second app, a run interrupts with ask, then assign receives the interrupt events and { request, actor: 'alice' } of the run's request; the elicitation record's assignees are ['alice'] and the approval record's ['editor']; bob's resume gets 403: both records stay pending, the run is not claimed and no tool runs; alice's resume runs ask; the 401 run ends with RUN_ERROR code interrupt_not_recorded, and nothing is recorded", async () => {
    const h = harness({ ask: true })
    const assigned: {
      readonly events: readonly InterruptEvent[]
      readonly request: Request
      readonly actor: string
    }[] = []
    h.policy.assign = (events, { request, actor }) => {
      assigned.push({ events, request, actor })
      return { assignees: ['editor'], ttlMs: DAY }
    }
    const consulted: string[] = []
    h.policy.canAnswer = (actor) => {
      consulted.push(actor)
      return true
    }

    h.next(callTurn({ name: 'ask', input: ASK }, { name: 'publish', input: { text: 'draft' } }))
    const request = rawRequest('/agents/writer/runs', newRunBody('r1'), { actor: 'alice' })
    const interrupted = await framesOf(await h.app.handle(request))
    expect(interrupted.interrupts).toHaveLength(2)
    expect(assigned).toHaveLength(1)
    const [call] = assigned
    expect(call?.actor).toBe('alice')
    expect(call?.request).toBe(request)
    expect(call?.events.map((event) => [event.type, event.request.call?.name]).sort()).toEqual([
      ['interrupt', 'ask'],
      ['interrupt', 'publish'],
    ])
    const records = h.records()
    expect(records.map((record) => [record.toolName, record.assignees]).sort()).toEqual([
      ['ask', ['alice']],
      ['publish', ['editor']],
    ])

    const { ask, publish } = byTool(records)
    const answers = [
      resolved(ask ?? '', { action: 'accept', content: CONTENT }),
      resolved(publish ?? ''),
    ]
    const bob = await h.resume(answers, { actor: 'bob' })
    expect(bob.status).toBe(403)
    expect(consulted).toEqual([])
    expect(h.records().map((record) => record.status)).toEqual(['pending', 'pending'])
    expect(h.store.toJSON().runs.map((run) => run.claimed)).toEqual([false])
    expect(h.log.started).toEqual([])

    h.next(callTurn({ name: 'answer', input: ANSWER }))
    const alice = await framesOf(await h.resume(answers, { actor: 'alice' }))
    expect(alice.finished).toMatchObject({ outcome: { type: 'success' } })
    expect(consulted).toEqual(['alice', 'alice'])
    expect([...h.log.started].sort()).toEqual(['ask', 'publish'])

    const second = harness({ ask: true })
    second.policy.actor = () => new Response(null, { status: 401 })
    const secondAssigned: unknown[] = []
    second.policy.assign = (events) => {
      secondAssigned.push(events)
      return { assignees: ['editor'], ttlMs: DAY }
    }
    second.next(callTurn({ name: 'ask', input: ASK }))
    const { frames } = await second.newRun('r2')
    expect(frames.at(-1)).toMatchObject({ type: 'RUN_ERROR', code: 'interrupt_not_recorded' })
    expect(second.store.toJSON()).toEqual({ records: [], runs: [] })
    expect(secondAssigned).toEqual([])
  })
})

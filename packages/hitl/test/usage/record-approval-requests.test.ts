// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: when a run pauses, store what a reviewer needs to decide: the tool, its input and effect,
// why it waits, who may answer and until when. The guide records one request (docs/guides/hitl.md,
// "The steps", step 3); this file shows every field of a record, a pause asked by a middleware
// rather than a tool, and what happens when the same events are recorded twice, as a retried
// webhook or queue message would do.
import { type AgentEvent, defineAgent, type Tool } from '@lugos/core'
import { createApprovals, memoryApprovalStore } from '@lugos/hitl'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

/** A tool that changes data and always waits for a human. */
const saveNote: Tool = {
  name: 'save_note',
  description: 'Saves a note in the customer file.',
  inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
  effect: 'write',
  needsApproval: true,
  execute: () => 'saved',
}

/** A tool that only sends a message out, and also waits for a human. */
const notify: Tool = { ...saveNote, name: 'notify', description: 'Notifies.', effect: 'external' }

async function eventsOf(run: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of run) events.push(event)
  return events
}

/** A run whose model asks for `save_note` and `notify` in one step, so it pauses on both. */
function pausedRun() {
  const agent = defineAgent({
    name: 'support',
    model: fakeModel([
      [
        { type: 'tool-call', callId: 'call-1', name: 'save_note', input: '{"text":"Refunded."}' },
        { type: 'tool-call', callId: 'call-2', name: 'notify', input: '{"text":"Done."}' },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
    ]),
    tools: [saveNote, notify],
    budget: { maxSteps: 4 },
    ids: sequentialIds('sup-'),
  })
  return eventsOf(agent.run('Note the refund and tell the customer.'))
}

describe('record approval requests', () => {
  it('FR-H1: given an agent interrupted for approval, when record stores it with assignees and a time to live, then each request is pending with createdAt and expiresAt from the clock, and the run state is stored once', async () => {
    const store = memoryApprovalStore()
    const desk = createApprovals({ store, clock: fixedClock(5_000) })
    const events = await pausedRun()
    const interrupts = events.flatMap((event) => (event.type === 'interrupt' ? [event] : []))
    expect(interrupts).toHaveLength(2)

    const writes = await desk.record(events, { assignees: ['ana', 'bob'], ttlMs: 60_000 })
    expect(writes.map(({ record }) => record)).toEqual([
      {
        requestId: interrupts[0]?.request.requestId,
        runId: 'sup-1',
        callId: 'call-1',
        toolName: 'save_note',
        input: { text: 'Refunded.' },
        effect: 'write',
        requestReason: 'save_note needs approval',
        assignees: ['ana', 'bob'],
        createdAt: 5_000,
        expiresAt: 65_000,
        status: 'pending',
        version: 0,
      },
      expect.objectContaining({ toolName: 'notify', effect: 'external', status: 'pending' }),
    ])
    // The store also holds the state to resume from, written once for the two requests.
    expect(await store.loadRun('sup-1')).toEqual({
      state: interrupts[0]?.state,
      version: 1,
      claimed: false,
    })
  })

  it('given events already recorded, when they are recorded again, then each write is a conflict holding the first record, and the run state is not written again', async () => {
    const store = memoryApprovalStore()
    const desk = createApprovals({ store, clock: fixedClock(5_000) })
    const events = await pausedRun()
    const first = await desk.record(events, { assignees: ['ana'], ttlMs: 60_000 })

    const again = await desk.record(events, { assignees: ['bob'], ttlMs: 1 })
    expect(again).toEqual(first.map(({ record }) => ({ kind: 'conflict', record })))
    expect(await store.loadRun('sup-1')).toMatchObject({ version: 1 })
  })

  it('given a run already answered and claimed for its resume, when its events are recorded again late, then the run stays claimed and cannot be resumed twice', async () => {
    const desk = createApprovals({ store: memoryApprovalStore(), clock: fixedClock(5_000) })
    const events = await pausedRun()
    const writes = await desk.record(events, { assignees: ['ana'], ttlMs: 60_000 })
    for (const { record } of writes) {
      await desk.answer(record.requestId, { actor: 'ana', answer: 'approved' })
    }
    expect(await desk.resumeOptions('sup-1')).toMatchObject({ ready: true })

    await desk.record(events, { assignees: ['ana'], ttlMs: 60_000 })
    expect(await desk.resumeOptions('sup-1')).toEqual({ ready: false, reason: 'claimed' })
  })

  it('given a middleware that pauses the run before a model call, when the pause is recorded, then its record has the middleware reason and no tool call, input or effect', async () => {
    const agent = defineAgent({
      name: 'support',
      model: fakeModel([]),
      middleware: [{ beforeModel: () => ({ kind: 'interrupt', reason: 'Confirm first.' }) }],
      budget: { maxSteps: 4 },
      ids: sequentialIds('mw-'),
    })
    const desk = createApprovals({ store: memoryApprovalStore(), clock: fixedClock(0) })
    const [write] = await desk.record(await eventsOf(agent.run('Hello.')), {
      assignees: ['ana'],
      ttlMs: 60_000,
    })
    expect(write?.record).toMatchObject({ requestReason: 'Confirm first.', status: 'pending' })
    for (const field of ['callId', 'toolName', 'input', 'effect']) {
      expect(write?.record, field).not.toHaveProperty(field)
    }
  })
})

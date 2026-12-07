// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Durable runs served by the plugin (ADR 0008, section 8): FR-DU5 and FR-DU8, through the
// package's entry point, with app instances over the same stores standing for processes.
import { buildResumeArray } from '@ag-ui/client'
import { describe, expect, it } from 'vitest'
import { clientFor } from '../support/client.ts'
import { afterBegin, afterInterrupt, afterSettle, durableWorld } from '../support/durable.ts'
import { framesOf, resolved, textTurn, toolTurn } from '../support/runs.ts'

/**
 * Reads a response to its end: the race partner of an instance's `killed`, so that a run that is
 * never killed ends the wait and the assertions that follow tell what happened.
 */
const drained = async (response: Promise<Response>) => (await response).text()

describe('FR-DU5', () => {
  it("FR-DU5: given the plugin with a desk whose runs use memoryRunStore, a scenario run interrupted for publish's approval, a resumed execution killed after publish's settle, a second app instance over the same stores and a run killed after publish's begin, when the client resumes the first run approved, raw resends of the same entries by the same actor go to the second app before expiresAt, at it and after the run ended, and the begun run is resent at expiresAt then resumed with { answer: 'approved', input } and { answer: 'approved' }, then the resend before expiresAt gets 409, the one at expiresAt ends with success with publish run once in total, the last gets 409; the begun run's resend ends with an interrupt listing the unknown-outcome request, the resume with input gets 400 with the record pending and nothing run, and the plain approval runs publish once more and ends with success", async () => {
    const w = durableWorld()
    const a = w.instance('a')
    const client = clientFor(a.app, 'writer', { headers: { 'x-actor': 'editor' } })
    a.next(toolTurn(['publish']))
    const first = await client.run({ runId: 'r1' })
    expect(first.at(-1)).toMatchObject({ type: 'RUN_FINISHED', outcome: { type: 'interrupt' } })
    const [interrupt] = client.agent.pendingInterrupts
    const entries = buildResumeArray(client.agent.pendingInterrupts, {
      [interrupt?.id ?? '']: { status: 'resolved', payload: { answer: 'approved' } },
    })
    const runId = (await w.record(interrupt?.id ?? ''))?.runId ?? ''

    a.killAfter(afterSettle)
    a.next(textTurn('Published.'))
    await Promise.race([a.killed, client.attempt({ runId: 'r2', resume: entries })])
    expect(w.log.ran.map((ran) => ran.name)).toEqual(['publish'])

    const b = w.instance('b')
    const expiresAt = (await w.lease(runId))?.expiresAt ?? 0
    w.clock.set(expiresAt - 1)
    expect((await b.resume(entries, 'r3')).status).toBe(409)
    w.clock.set(expiresAt)
    b.next(textTurn('Published.'))
    const recovered = await framesOf(await b.resume(entries, 'r4'))
    expect(recovered.finished).toMatchObject({ outcome: { type: 'success' } })
    expect(w.log.ran.map((ran) => ran.name)).toEqual(['publish'])
    expect((await b.resume(entries, 'r5')).status).toBe(409)

    const c = w.instance('c')
    c.next(toolTurn(['publish']))
    const [request] = (await framesOf(await c.newRun('r6'))).interrupts
    const begunId = (await w.record(request?.id ?? ''))?.runId ?? ''
    c.killAfter(afterBegin)
    await Promise.race([c.killed, drained(c.resume([resolved(request?.id ?? '')], 'r7'))])
    w.clock.set((await w.lease(begunId))?.expiresAt ?? 0)
    const d = w.instance('d')
    const resent = await framesOf(await d.resume([resolved(request?.id ?? '')], 'r8'))
    expect(resent.finished).toMatchObject({
      outcome: { type: 'interrupt', interrupts: [{ reason: 'outcome_unknown' }] },
    })
    const unknownId = resent.interrupts[0]?.id ?? ''
    expect(await w.record(unknownId)).toMatchObject({ runId: begunId, status: 'pending' })

    const edited = { answer: 'approved', input: { text: 'other' } }
    expect((await d.resume([resolved(unknownId, edited)], 'r9')).status).toBe(400)
    expect(await w.record(unknownId)).toMatchObject({ status: 'pending' })
    expect(w.log.started).toEqual(['publish'])

    d.next(textTurn('Published.'))
    const approved = await framesOf(await d.resume([resolved(unknownId)], 'r10'))
    expect(approved.finished).toMatchObject({ outcome: { type: 'success' } })
    expect(w.log.ran.map((ran) => ran.name)).toEqual(['publish', 'publish'])
  })
})

describe('FR-DU8', () => {
  it("FR-DU8: given the plugin with a desk whose runs use memoryRunStore, a run resumed approved whose resumed execution interrupts again and is killed after its interrupt save, before the recording, and a second app instance over the same stores, when the same actor resends the first resume entries, then resumes the new request approved, then the resend streams RUN_FINISHED with an interrupt outcome listing the new request, recorded through the plugin's path (its asker and assign), and nothing runs; the second resume runs the run to success", async () => {
    const w = durableWorld(['publish', 'archive'])
    const a = w.instance('a')
    a.next(toolTurn(['publish']))
    const [interrupt] = (await framesOf(await a.newRun('r1'))).interrupts
    const entries = [resolved(interrupt?.id ?? '')]
    a.killAfter(afterInterrupt)
    a.next(toolTurn(['archive']))
    await Promise.race([a.killed, drained(a.resume(entries, 'r2'))])
    expect(w.log.ran.map((ran) => ran.name)).toEqual(['publish'])
    expect(w.assigned).toHaveLength(1)

    const b = w.instance('b')
    const unused = b.next(textTurn('Archived.'))
    const resent = await framesOf(await b.resume(entries, 'r3'))
    expect(resent.finished).toMatchObject({
      outcome: { type: 'interrupt', interrupts: [{ reason: 'tool_approval' }] },
    })
    const archiveId = resent.interrupts[0]?.id ?? ''
    expect(await w.record(archiveId)).toMatchObject({
      toolName: 'archive',
      status: 'pending',
      assignees: ['editor'],
    })
    expect(w.assigned.at(-1)).toEqual({ actor: 'editor', requests: [archiveId] })
    expect(w.log.started).toEqual(['publish'])
    expect(unused.requests).toEqual([])

    b.next(textTurn('Archived.'))
    const resumed = await framesOf(await b.resume([resolved(archiveId)], 'r4'))
    expect(resumed.finished).toMatchObject({ outcome: { type: 'success' } })
    expect(w.log.ran.map((ran) => ran.name)).toEqual(['publish', 'archive'])
  })
})

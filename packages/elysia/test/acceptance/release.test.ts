// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A claim given up when the resumed run cannot start (ADR 0007, section 6): FR-RV4.
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { framesOf, harness, resolved, textTurn, toolTurn } from '../support/runs.ts'

describe('FR-RV4', () => {
  it("FR-RV4: given the plugin with approvals; a run interrupted for approval; a start that, when resuming, first returns a per-run model with another id, then the agent's, when a resume is sent, then the same resume again, then a third time after the run ended, then the first gets 500 and leaves the answers recorded and the run unclaimed; the second streams, the tool runs once, and the run ends with success; the third gets 409, and the tool has run once", async () => {
    const h = harness()
    h.next(toolTurn(['publish']))
    const [interrupt] = (await h.newRun('r1')).interrupts
    const answer = [resolved(interrupt?.id ?? '')]

    h.queue.push(fakeModel([textTurn('Published.')], { id: 'other:model' }))
    const first = await h.resume(answer, { runId: 'r2' })
    expect(first.status).toBe(500)
    expect(h.records().map(({ status, answeredBy }) => ({ status, answeredBy }))).toEqual([
      { status: 'approved', answeredBy: 'editor' },
    ])
    expect(h.store.toJSON().runs.map((run) => run.claimed)).toEqual([false])
    expect(h.log.started).toEqual([])

    h.next(textTurn('Published.'))
    const second = await framesOf(await h.resume(answer, { runId: 'r3' }))
    expect(second.finished).toMatchObject({ outcome: { type: 'success' } })
    expect(h.log.ran.map((ran) => ran.name)).toEqual(['publish'])

    const third = await h.resume(answer, { runId: 'r4' })
    expect(third.status).toBe(409)
    expect(h.log.ran.map((ran) => ran.name)).toEqual(['publish'])
  })
})

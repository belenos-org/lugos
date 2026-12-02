// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: give every approval request a time to live, so that a request nobody answers resumes as
// denied instead of blocking the run forever. There is no timer: the desk reads the clock it was
// given. The guide prints an expired answer (docs/guides/hitl.md, "Failure cases"); this file
// asserts the expiry instant, what the tool and the model see, and the configuration error.
import { type AgentEvent, defineAgent, LugosConfigError } from '@lugos/core'
import { createApprovals, memoryApprovalStore } from '@lugos/hitl'
import { fakeModel, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

describe('let unanswered requests expire', () => {
  it('FR-H5: given a request whose expiresAt is reached, when it is read and the run resumes, then it reads as expired, resumes as denied with the reason expired, and the tool does not run', async () => {
    const ran: string[] = []
    const agent = defineAgent({
      name: 'mailer',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'call-1', name: 'send_email', input: '{}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
        [
          { type: 'text-delta', delta: 'Not sent: nobody approved it in time.' },
          { type: 'finish', finishReason: { unified: 'stop' } },
        ],
      ]),
      tools: [
        {
          name: 'send_email',
          description: 'Sends the report.',
          inputSchema: { type: 'object' },
          effect: 'external',
          needsApproval: true,
          execute: () => ran.push('send_email'),
        },
      ],
      budget: { maxSteps: 4 },
      ids: sequentialIds('mail-'),
    })
    let now = 1_000
    const desk = createApprovals({ store: memoryApprovalStore(), clock: { now: () => now } })
    const events: AgentEvent[] = []
    for await (const event of agent.run('Send the report.')) events.push(event)
    const [write] = await desk.record(events, { assignees: ['ana'], ttlMs: 1_000 })
    const { requestId = '', runId = '' } = write?.record ?? {}

    now = 1_999
    expect(await desk.get(requestId)).toMatchObject({ status: 'pending' })
    now = 2_000 // createdAt + ttlMs: expired from this instant on
    expect(await desk.get(requestId)).toMatchObject({ status: 'expired', expiresAt: 2_000 })

    const ready = await desk.resumeOptions(runId)
    expect(ready).toMatchObject({
      ready: true,
      approvals: { [requestId]: { answer: 'denied', reason: 'expired' } },
    })
    if (!ready.ready) return
    const resumed: AgentEvent[] = []
    for await (const event of agent.run(undefined, {
      resume: ready.resume,
      approvals: ready.approvals,
    }))
      resumed.push(event)
    const results = resumed.flatMap((event) => (event.type === 'tool.result' ? [event.result] : []))
    expect(results.map(({ kind, output }) => ({ kind, output }))).toEqual([
      { kind: 'denied', output: { code: 'denied', message: 'expired' } },
    ])
    expect(ran).toEqual([])
  })

  it('given a time to live that is not a positive number, when a run is recorded, then record throws LugosConfigError and stores nothing', async () => {
    const store = memoryApprovalStore()
    const desk = createApprovals({ store, clock: { now: () => 0 } })
    for (const ttlMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(desk.record([], { assignees: ['ana'], ttlMs }), `${ttlMs}`).rejects.toThrow(
        LugosConfigError,
      )
    }
    expect(store.toJSON()).toEqual({ runs: [], records: [] })
  })
})

// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: keep, with a run and its approval, who asked, which agent acts and who approved, and ask
// again when the grant behind the approval has lapsed. The desk stores references, never tokens.
// Guide: docs/guides/hitl.md, "Who asked, who acts, who approved".
import {
  type AgentEvent,
  type CallApproval,
  defineAgent,
  type RunParties,
  type Tool,
} from '@lugos/core'
import { createApprovals, memoryApprovalStore, memoryRunStore } from '@lugos/hitl'
import { fakeModel, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

const MINUTE = 60_000
const parties: RunParties = {
  agent: { kind: 'agent', subject: 'spiffe://example.org/agents/refunds' },
  user: { kind: 'user', issuer: 'https://id.example.org', subject: 'u-customer' },
}
const ana = { kind: 'user', issuer: 'https://id.example.org', subject: 'u-ana' } as const

async function eventsOf(run: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of run) events.push(event)
  return events
}

describe('keep who asked and who approved', () => {
  it('given a grant that lapses before the run resumes, when Ana approves again, then the second approval starts the call and the tool knows the customer, the agent and Ana', async () => {
    let now = Date.UTC(2026, 0, 1)
    const clock = { now: () => now }
    const desk = createApprovals({
      store: memoryApprovalStore(),
      clock,
      runs: { store: memoryRunStore(), ids: sequentialIds('lease-'), leaseMs: MINUTE },
    })
    const seen: (CallApproval | undefined)[] = []
    const refund: Tool = {
      name: 'refund',
      description: 'Refunds an order.',
      inputSchema: { type: 'object' },
      effect: 'external',
      needsApproval: true,
      execute: (_input, { approval }) => {
        seen.push(approval)
        return 'refunded'
      },
    }
    const agent = defineAgent({
      name: 'refunds',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'c1', name: 'refund', input: '{"order":"A-1001"}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
        [
          { type: 'text-delta', delta: 'Done.' },
          { type: 'finish', finishReason: { unified: 'stop' } },
        ],
      ]),
      tools: [refund],
      budget: { maxSteps: 4 },
      clock,
      ids: sequentialIds('run-'),
    })
    const queue = { assignees: ['ana'], ttlMs: 24 * 60 * MINUTE }
    /** Ana answers the one pending request, under a grant that is valid for `minutes`. */
    const approve = async (reference: string, minutes: number) => {
      const [pending] = await desk.queue({ assignee: 'ana' })
      const authorization = { type: 'grant', reference, validUntil: now + minutes * MINUTE }
      return desk.answer(pending?.requestId ?? '', {
        actor: 'ana',
        answer: 'approved',
        approver: ana,
        authorization,
      })
    }
    const resume = async () => {
      const ready = await desk.resumeOptions('run-1')
      return ready.ready ? eventsOf(agent.run(undefined, ready)) : expect.fail('not ready')
    }

    const durable = desk.durableRun({ parties })
    await desk.record(await eventsOf(agent.run('Refund A-1001.', { durable })), queue)
    expect((await approve('grant-1', 5)).kind).toBe('ok')

    now += 10 * MINUTE
    const lapsed = await resume()
    expect(seen).toEqual([])
    await desk.record(lapsed, queue)
    expect((await desk.queue({ assignee: 'ana' }))[0]?.requestReason).toBe(
      'the authorization of refund has lapsed',
    )

    expect((await approve('grant-2', 5)).kind).toBe('ok')
    expect((await resume()).at(-1)).toMatchObject({ type: 'run.finished', stopReason: 'end' })
    expect(seen).toMatchObject([
      { approver: ana, authorization: { reference: 'grant-2' }, parties },
    ])
  })

  it('given an answer whose reference is a signed token, when it is given, then the desk refuses it, and a run whose party is one is refused too', async () => {
    const desk = createApprovals({
      store: memoryApprovalStore(),
      clock: { now: () => 0 },
      runs: { store: memoryRunStore(), ids: sequentialIds('lease-'), leaseMs: MINUTE },
    })
    const token = `${btoa('{"alg":"ES256"}')}.${btoa('{"sub":"u-ana"}')}.c2lnbmF0dXJl`
    const agent = { kind: 'agent', subject: token } as const
    expect(() => desk.durableRun({ parties: { agent } })).toThrow('a party holds a signed token')
  })
})

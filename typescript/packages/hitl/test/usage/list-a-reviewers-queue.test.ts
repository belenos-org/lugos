// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: show each reviewer the requests waiting for them, oldest first. Who the assignees are is
// the application's rule; the desk records them and answers `queue` and `get`.
import { type AgentEvent, defineAgent } from '@lugos/core'
import { createApprovals, memoryApprovalStore } from '@lugos/hitl'
import { fakeModel, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

const DAY = 86_400_000

/** The events of a run of a fresh agent, interrupted before its `deploy` tool call. */
async function interruptedDeploy(prefix: string): Promise<AgentEvent[]> {
  const agent = defineAgent({
    name: 'deployer',
    model: fakeModel([
      [
        { type: 'tool-call', callId: 'call-1', name: 'deploy', input: '{"env":"prod"}' },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
    ]),
    tools: [
      {
        name: 'deploy',
        description: 'Deploys the service.',
        inputSchema: { type: 'object', properties: { env: { type: 'string' } } },
        effect: 'external',
        needsApproval: true,
        execute: () => 'deployed',
      },
    ],
    budget: { maxSteps: 2 },
    ids: sequentialIds(prefix),
  })
  const events: AgentEvent[] = []
  for await (const event of agent.run('Deploy to prod.')) events.push(event)
  return events
}

describe("list a reviewer's queue", () => {
  it("FR-H6: given requests for two assignees created at different times, one already answered, when queue is called for an assignee, then it lists that assignee's pending requests by creation time", async () => {
    let now = 0
    const desk = createApprovals({ store: memoryApprovalStore(), clock: { now: () => now } })
    const created = async (prefix: string, at: number, assignees: string[]) => {
      now = at
      const [write] = await desk.record(await interruptedDeploy(prefix), { assignees, ttlMs: DAY })
      return write?.record.requestId
    }
    const late = await created('late-', 300, ['ana'])
    const bobs = await created('bob-', 100, ['bob'])
    const shared = await created('shared-', 200, ['ana', 'bob'])
    const answered = await created('answered-', 50, ['ana'])
    await desk.answer(answered ?? '', { actor: 'ana', answer: 'denied' })

    now = 400
    const queueOf = async (assignee: string) =>
      (await desk.queue({ assignee })).map((record) => record.requestId)
    expect(await queueOf('ana')).toEqual([shared, late])
    expect(await queueOf('bob')).toEqual([bobs, shared])
    expect(await queueOf('carol')).toEqual([])
  })

  it('given a pending request, when its expiresAt is reached, then it leaves the queue and get reads it as expired; get reads an unknown request as undefined', async () => {
    let now = 1_000
    const desk = createApprovals({ store: memoryApprovalStore(), clock: { now: () => now } })
    const [write] = await desk.record(await interruptedDeploy('q-'), {
      assignees: ['ana'],
      ttlMs: 1_000,
    })
    const requestId = write?.record.requestId ?? ''
    expect(await desk.queue({ assignee: 'ana' })).toEqual([
      expect.objectContaining({ requestId, toolName: 'deploy', input: { env: 'prod' } }),
    ])

    now = 2_000
    expect(await desk.queue({ assignee: 'ana' })).toEqual([])
    expect(await desk.get(requestId)).toMatchObject({ status: 'expired', expiresAt: 2_000 })
    expect(await desk.get('no-such-request')).toBeUndefined()
  })
})

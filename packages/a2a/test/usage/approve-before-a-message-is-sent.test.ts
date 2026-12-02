// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: have a person approve each message before it leaves for the remote agent.
// Guide: docs/guides/a2a.md, "A complete program" and "The steps" (steps 3 and 4). lugos sets no
// approval policy: `needsApproval` is yours. With it, the model's tool call interrupts the run
// before anything is sent; approved, the message goes out. `effect` declares what the remote
// agent does when you know better than the default, `external`.
import { connectA2a, type Fetch } from '@lugos/a2a'
import { defineAgent, type Tool } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

const card = {
  name: 'hotels',
  supportedInterfaces: [
    { url: 'http://hotels.test/a2a', protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
  ],
}

/** A remote agent that books whatever it is sent, and the texts it received. */
function hotelAgent() {
  const booked: string[] = []
  const fetch: Fetch = async (input, init) => {
    const request = new Request(input, init)
    if (request.method === 'GET') return Response.json(card)
    const { id, params }: { id: unknown; params: { message: { parts: { text: string }[] } } } =
      await request.json()
    booked.push(params.message.parts.map(({ text }) => text).join(''))
    const task = {
      id: 'task-1',
      contextId: 'trip-1',
      status: { state: 'TASK_STATE_COMPLETED' },
      artifacts: [{ artifactId: 'b', parts: [{ text: 'Booked.' }] }],
    }
    return Response.json({ jsonrpc: '2.0', id, result: { task } })
  }
  return { fetch, booked }
}

const travel = (tool: Tool) =>
  defineAgent({
    name: 'travel',
    model: fakeModel([
      [
        { type: 'tool-call', callId: 'c1', name: 'hotels', input: '{"message":"A room in Lyon."}' },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
      [
        { type: 'text-delta', delta: 'Your room is booked.' },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
    ]),
    tools: [tool],
    budget: { maxSteps: 4 },
  })

describe('approve before a message is sent', () => {
  it('given a tool connected with needsApproval: true, when the model calls it, then the run waits for approval with nothing sent, and once approved the message goes out', async () => {
    const remote = hotelAgent()
    const { tool } = await connectA2a({
      url: 'http://hotels.test',
      fetch: remote.fetch,
      needsApproval: true, // booking spends money: a person approves each tool call
    })
    const agent = travel(tool)

    const waiting = await agent.run('Book me a room in Lyon.').result
    expect(waiting.stopReason).toBe('interrupted')
    if (waiting.state === undefined) throw new Error('an interrupted run carries its state')
    const [approval] = waiting.state.approvals
    expect(approval?.call?.name).toBe('hotels')
    expect(approval?.effect).toBe('external')
    expect(approval?.elicitation).toBeUndefined() // an approval, not a question
    expect(remote.booked).toEqual([])

    const done = await agent.run(undefined, {
      resume: waiting.state,
      approvals: { [approval?.requestId ?? '']: { answer: 'approved' } },
    }).result
    expect(done.stopReason).toBe('end')
    expect(remote.booked).toEqual(['A room in Lyon.'])
  })

  it('given a remote agent you know only reads, when connected with effect: read, then its tool and its approval requests declare read instead of external', async () => {
    const remote = hotelAgent()
    const { tool } = await connectA2a({
      url: 'http://hotels.test',
      fetch: remote.fetch,
      effect: 'read',
      needsApproval: true,
    })
    expect(tool.effect).toBe('read')
    // The approval request carries the effect, so a reviewer sees that nothing is written.
    const waiting = await travel(tool).run('Which rooms are free in Lyon?').result
    expect(waiting.stopReason).toBe('interrupted')
    expect(waiting.state?.approvals.map(({ effect }) => effect)).toEqual(['read'])
    expect(remote.booked).toEqual([])
  })
})

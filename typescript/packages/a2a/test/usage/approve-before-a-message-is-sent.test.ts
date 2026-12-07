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

/** An assistant whose model sends `message` to the hotels tool once, then answers. */
const travel = (tool: Tool, message: string) =>
  defineAgent({
    name: 'travel',
    model: fakeModel([
      [
        { type: 'tool-call', callId: 'c1', name: 'hotels', input: JSON.stringify({ message }) },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
      [
        { type: 'text-delta', delta: 'Done.' },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
    ]),
    tools: [tool],
    budget: { maxSteps: 4 },
  })

/** Your policy: a message that books spends money, so a person approves it first. */
const books = (input: unknown) =>
  typeof input === 'object' && input !== null && 'message' in input
    ? String(input.message).startsWith('Book')
    : true

describe('approve before a message is sent', () => {
  it('given a tool connected with your needsApproval policy, when the model asks a question and then books, then the question goes out at once, the booking waits for approval with nothing sent, and once approved it goes out; with effect: read the approval request declares read', async () => {
    const remote = hotelAgent()
    const { tool } = await connectA2a({
      url: 'http://hotels.test',
      fetch: remote.fetch,
      needsApproval: books, // true would ask before every message
    })
    expect(tool.effect).toBe('external')

    // A question: the policy lets it through, and it is sent at once.
    const asked = await travel(tool, 'Which rooms are free in Lyon?').run('Rooms in Lyon?').result
    expect(asked.stopReason).toBe('end')
    expect(remote.booked).toEqual(['Which rooms are free in Lyon?'])

    // A booking: the run waits for a person, and nothing is sent.
    const agent = travel(tool, 'Book a room in Lyon.')
    const waiting = await agent.run('Book me a room in Lyon.').result
    expect(waiting.stopReason).toBe('interrupted')
    if (waiting.state === undefined) throw new Error('an interrupted run carries its state')
    const [approval] = waiting.state.approvals
    expect(approval?.call?.name).toBe('hotels')
    expect(approval?.effect).toBe('external')
    expect(approval?.elicitation).toBeUndefined() // an approval, not a question
    expect(remote.booked).toHaveLength(1)

    // Approved: the message goes out.
    const done = await agent.run(undefined, {
      resume: waiting.state,
      approvals: { [approval?.requestId ?? '']: { answer: 'approved' } },
    }).result
    expect(done.stopReason).toBe('end')
    expect(remote.booked).toEqual(['Which rooms are free in Lyon?', 'Book a room in Lyon.'])

    // A remote agent you know only reads: say so with effect, which the approval request carries.
    const lookup = await connectA2a({
      url: 'http://hotels.test',
      fetch: remote.fetch,
      effect: 'read',
      needsApproval: true,
    })
    expect(lookup.tool.effect).toBe('read')
    const reading = await travel(lookup.tool, 'Book a room in Lyon.').run('Lyon?').result
    expect(reading.state?.approvals.map(({ effect }) => effect)).toEqual(['read'])
  })
})

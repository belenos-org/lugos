// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: show a reviewer the approval requests waiting for them, with `GET <prefix>/approvals`.
// The guide reads a queue of one request:
// https://github.com/belenos-org/lugos/blob/main/docs/guides/elysia.md#a-complete-program
// This file shows how `assign` routes requests to reviewers with a time to live, what the queue
// keeps out (other reviewers' requests, expired ones), its order, and its refusals.
import { defineAgent, type Tool } from '@lugos/core'
import { type LugosApprovals, lugos } from '@lugos/elysia'
import { createApprovals, memoryApprovalStore } from '@lugos/hitl'
import { fakeModel } from '@lugos/testing'
import { Elysia } from 'elysia'
import { describe, expect, it } from 'vitest'

const DAY = 86_400_000
const START = Date.UTC(2200, 0, 1)

/** A `write` tool that a human approves before it runs. */
const approved = (name: string): Tool => ({
  name,
  description: `Runs ${name}.`,
  inputSchema: { type: 'object' },
  effect: 'write',
  needsApproval: true,
  execute: () => `${name} done`,
})

/** Who reviews each tool, and for how long the request stays open: the application's policy. */
const EDITOR = { assignees: ['editor'], ttlMs: DAY }
const ROUTING: Record<string, { assignees: string[]; ttlMs: number }> = {
  publish: EDITOR,
  archive: { assignees: ['archivist'], ttlMs: DAY },
  breaking: { assignees: ['editor'], ttlMs: 10 }, // breaking news: decide now or never
}

describe('list the approval queue', () => {
  it('FR-EL6: given two pending requests assigned to editor created at different times, one assigned to other and one expired, when GET /approvals is sent as editor, then with an actor hook returning 401, then editor gets the two pending requests by creation time without the expired one and other’s, and the second request gets 401', async () => {
    let now = START
    const clock = { now: () => now }
    // Four runs in turn: each model call asks for one tool call, which interrupts the run.
    const toolCalls = ['publish', 'archive', 'breaking', 'publish']
    const writer = defineAgent({
      name: 'writer',
      model: fakeModel(
        toolCalls.map((name, index) => [
          { type: 'tool-call', callId: `call-${index}`, name, input: '{}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ]),
      ),
      tools: ['publish', 'archive', 'breaking'].map(approved),
      budget: { maxSteps: 2 },
    })
    const app = new Elysia().use(
      lugos({
        agents: { writer },
        start: () => ({ input: 'Handle the next article.' }),
        approvals: {
          desk: createApprovals({ store: memoryApprovalStore(), clock }),
          actor: (request) => request.headers.get('x-user') ?? new Response(null, { status: 401 }),
          canAnswer: (actor) => actor === 'editor',
          // Every interrupt of a run gets the routing of its tool.
          assign: (interrupts) => ROUTING[interrupts[0]?.request.call?.name ?? ''] ?? EDITOR,
        },
        // Both routes live under the prefix: the runs and the queue.
        prefix: '/ai',
      }),
    )
    for (const [index] of toolCalls.entries()) {
      now = START + index * 1000
      await app
        .handle(
          new Request('http://localhost/ai/agents/writer/runs', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-user': 'alice' },
            body: JSON.stringify({
              threadId: 't',
              runId: `r${index}`,
              messages: [],
              tools: [],
              context: [],
            }),
          }),
        )
        .then((response) => response.text())
    }
    now = START + 5000

    const response = await app.handle(
      new Request('http://localhost/ai/approvals', { headers: { 'x-user': 'editor' } }),
    )

    expect(response.status).toBe(200)
    const queue: unknown = await response.json()
    expect(queue).toEqual([
      expect.objectContaining({
        toolName: 'publish',
        callId: 'call-0',
        input: {},
        effect: 'write',
        requestReason: 'publish needs approval',
        assignees: ['editor'],
        createdAt: START,
        expiresAt: START + DAY,
        status: 'pending',
      }),
      expect.objectContaining({ toolName: 'publish', createdAt: START + 3000, status: 'pending' }),
    ])
    const anonymous = await app.handle(new Request('http://localhost/ai/approvals'))
    expect(anonymous.status).toBe(401)
  })

  it('given an actor hook or an approval store that throws, when GET /approvals is sent, then 500 with a generic body that never shows the error', async () => {
    const secret = 'db password is hunter2'
    const fail = () => {
      throw new Error(secret)
    }
    const desk = createApprovals({ store: memoryApprovalStore(), clock: { now: () => START } })
    const policy = {
      canAnswer: () => true,
      assign: () => ({ assignees: ['editor'], ttlMs: DAY }),
    }
    const broken: LugosApprovals[] = [
      { desk, actor: fail, ...policy },
      { desk: { ...desk, queue: async () => fail() }, actor: () => 'editor', ...policy },
    ]
    for (const approvals of broken) {
      const app = new Elysia().use(lugos({ agents: {}, start: () => ({}), approvals }))

      const response = await app.handle(new Request('http://localhost/approvals'))

      expect(response.status).toBe(500)
      expect(await response.text()).not.toContain(secret)
    }
  })
})

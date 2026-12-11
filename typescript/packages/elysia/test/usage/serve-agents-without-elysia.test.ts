// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: serve agents, their approvals and the queue from a server that is not Elysia.
// `aguiRouter` takes the plugin's options and returns a fetch handler, for `Bun.serve({ fetch })`,
// `Deno.serve(fetch)` or any framework that mounts one. Elysia need not be installed.
import { defineAgent, type Tool } from '@lugos/core'
import { aguiRouter, type LugosApprovals, type LugosOptions } from '@lugos/elysia/router'
import { createApprovals, memoryApprovalStore } from '@lugos/hitl'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

describe('serve agents without Elysia', () => {
  it('given an agent whose tool needs approval behind aguiRouter, when a user starts a run, an editor reads the queue and approves, then the tool runs once, and a run not posted as JSON gets 415 and an unknown path 404', async () => {
    const published: unknown[] = []
    const publish: Tool = {
      name: 'publish',
      description: 'Publishes an article.',
      inputSchema: { type: 'object' },
      effect: 'write',
      needsApproval: true,
      execute: (input) => {
        published.push(input)
        return 'published'
      },
    }
    const writer = defineAgent({
      name: 'writer',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'call-1', name: 'publish', input: '{"id":7}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
        [
          { type: 'text-delta', delta: 'Article 7 is online.' },
          { type: 'finish', finishReason: { unified: 'stop' } },
        ],
      ]),
      tools: [publish],
      budget: { maxSteps: 4 },
    })
    const approvals: LugosApprovals = {
      desk: createApprovals({ store: memoryApprovalStore(), clock: { now: () => Date.now() } }),
      // Your session, read from the request; here a header stands for it.
      actor: (request) => request.headers.get('x-user') ?? new Response(null, { status: 401 }),
      canAnswer: (actor) => actor === 'editor',
      assign: () => ({ assignees: ['editor'], ttlMs: 86_400_000 }),
    }
    const options: LugosOptions = {
      agents: { writer },
      start: () => ({ input: 'Publish article 7.' }),
      approvals,
      prefix: '/ai',
    }
    const fetch = aguiRouter(options) // Bun.serve({ fetch })

    const post = (user: string, body: object, type = 'application/json') =>
      fetch(
        new Request('http://localhost/ai/agents/writer/runs', {
          method: 'POST',
          headers: { 'content-type': type, 'x-user': user },
          body: JSON.stringify({ threadId: 'thread-1', messages: [], ...body }),
        }),
      )
    await post('alice', { runId: 'run-1' }).then((response) => response.text())
    expect(published).toEqual([])

    const queue = await fetch(
      new Request('http://localhost/ai/approvals', { headers: { 'x-user': 'editor' } }),
    )
    const [request] = await queue.json()
    expect(request).toMatchObject({ toolName: 'publish', input: { id: 7 }, status: 'pending' })

    const resume = [
      { interruptId: request.requestId, status: 'resolved', payload: { answer: 'approved' } },
    ]
    expect((await post('alice', { runId: 'run-2', resume })).status).toBe(403)
    const approved = await post('editor', { runId: 'run-2', resume })
    expect(await approved.text()).toContain('Article 7 is online.')
    expect(published).toEqual([{ id: 7 }])

    // A page on another site can post text/plain without a CORS preflight: it is refused.
    expect((await post('alice', { runId: 'run-3' }, 'text/plain')).status).toBe(415)
    expect((await fetch(new Request('http://localhost/elsewhere'))).status).toBe(404)
  })
})

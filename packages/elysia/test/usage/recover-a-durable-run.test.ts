// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: serve durable runs, so that a run whose process dies while it runs an approved tool can
// be recovered by sending the same resume again. The README section:
// https://github.com/belenos-org/lugos/blob/main/packages/elysia/README.md#durable-runs
// Here a tool call that never settles stands for a process that died in the middle of it: its
// lease is never renewed, and the clock is moved past it.
import { defineAgent, type Tool } from '@lugos/core'
import { lugos } from '@lugos/elysia'
import { createApprovals, memoryApprovalStore, memoryRunStore } from '@lugos/hitl'
import { fakeModel, sequentialIds } from '@lugos/testing'
import { Elysia } from 'elysia'
import { describe, expect, it } from 'vitest'

type Frame = {
  readonly type: string
  readonly outcome?: { readonly type: string; readonly interrupts?: readonly { id: string }[] }
  readonly [key: string]: unknown
}

const LEASE_MS = 60_000

describe('recover a durable run', () => {
  it('given a durable desk and an approved publish whose process dies during the tool call, when the editor sends the same resume again before the lease expires, after it, again, with an edited input, then approves, then resends once the run ended, then 409, an outcome_unknown interrupt with the idempotency key, the same interrupt, 400 before canAnswer is asked, publish runs again under the same key and the run ends with success, and 409', async () => {
    let now = Date.UTC(2200, 0, 1)
    const clock = { now: () => now }
    const desk = createApprovals({
      store: memoryApprovalStore(),
      clock,
      // Your database adapters in production; lease owners must be unique across processes.
      runs: { store: memoryRunStore(), ids: sequentialIds('owner-'), leaseMs: LEASE_MS },
    })

    // The first execution of `publish` never settles: the process "dies" inside it.
    const keys: string[] = []
    let started = () => {}
    const begun = new Promise<void>((resolve) => {
      started = resolve
    })
    const publish: Tool = {
      name: 'publish',
      description: 'Publish an article.',
      inputSchema: { type: 'object' },
      effect: 'write',
      needsApproval: true,
      execute: (_input, ctx) => {
        keys.push(ctx.idempotencyKey) // the key a real tool passes to the service it calls
        if (keys.length === 1) {
          started()
          return new Promise(() => {})
        }
        return 'published'
      },
    }
    // One scripted model for the whole run, across its executions: it asks to publish, then,
    // once publish has run, answers.
    const writer = defineAgent({
      name: 'writer',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'call-1', name: 'publish', input: '{"slug":"harbour"}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
        [
          { type: 'text-delta', delta: 'Published.' },
          { type: 'finish', finishReason: { unified: 'stop' } },
        ],
      ]),
      tools: [publish],
      budget: { maxSteps: 4 },
    })
    const consulted: string[] = []
    const app = new Elysia().use(
      lugos({
        agents: { writer },
        // A new run is made durable here; a resumed run gets its save port from the desk.
        start: ({ resuming }) =>
          resuming ? {} : { input: 'Publish the harbour article.', durable: desk.durableRun() },
        approvals: {
          desk,
          actor: (request) => request.headers.get('x-user') ?? new Response(null, { status: 401 }),
          canAnswer: (actor, record) => {
            consulted.push(record.requestId)
            return actor === 'editor'
          },
          assign: () => ({ assignees: ['editor'], ttlMs: 86_400_000 }),
        },
      }),
    )
    const post = (body: object) =>
      app.handle(
        new Request('http://localhost/agents/writer/runs', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-user': 'editor' },
          body: JSON.stringify({
            threadId: 't',
            runId: 'r',
            messages: [],
            tools: [],
            context: [],
            ...body,
          }),
        }),
      )
    const framesOf = async (response: Response) =>
      (await response.text())
        .split('\n\n')
        .filter((frame) => frame !== '')
        .map((frame): Frame => JSON.parse(frame.slice('data: '.length)))
    const outcomeOf = async (response: Response) => (await framesOf(response)).at(-1)?.outcome

    const interrupted = await outcomeOf(await post({}))
    const approve = [
      {
        interruptId: interrupted?.interrupts?.[0]?.id,
        status: 'resolved',
        payload: { answer: 'approved' },
      },
    ]

    // The editor approves; publish starts and its process dies: the stream never ends.
    const dying = await post({ resume: approve })
    expect(dying.status).toBe(200)
    await begun

    // While the lease is live, another execution may still be running it.
    now += LEASE_MS - 1
    expect((await post({ resume: approve })).status).toBe(409)

    // Once it has expired, the same resume recovers the run from its latest save. publish may
    // have run, so a human decides whether to run it again.
    now += 1
    const recovered = await outcomeOf(await post({ resume: approve }))
    expect(recovered).toMatchObject({
      type: 'interrupt',
      interrupts: [
        {
          reason: 'outcome_unknown',
          toolCallId: 'call-1',
          metadata: { lugos: { effect: 'write', idempotencyKey: keys[0] } },
        },
      ],
    })
    const unknown = recovered?.interrupts?.[0]?.id ?? ''
    // Until it is answered, a resend lists it again, with its kind and key.
    expect(await outcomeOf(await post({ resume: approve }))).toEqual(recovered)

    // A retry runs with the original input under the same key: an edited input gets 400,
    // before the policy is even asked.
    consulted.length = 0
    const edited = await post({
      resume: [
        { interruptId: unknown, status: 'resolved', payload: { answer: 'approved', input: {} } },
      ],
    })
    expect(edited.status).toBe(400)
    expect(consulted).toEqual([])

    const retried = [{ interruptId: unknown, status: 'resolved', payload: { answer: 'approved' } }]
    expect(await outcomeOf(await post({ resume: retried }))).toEqual({ type: 'success' })
    expect(keys).toEqual([keys[0], keys[0]])

    // The run has ended: a resend gets 409 and runs nothing.
    expect((await post({ resume: retried })).status).toBe(409)
    expect(keys).toHaveLength(2)
  })
})

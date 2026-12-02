// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: mount an agent in an Elysia application, so that a browser runs it over AG-UI at
// `POST <prefix>/agents/:name/runs` (`/agents/:name/runs` without a prefix). The guide builds the same app with approvals:
// https://github.com/belenos-org/lugos/blob/main/docs/guides/elysia.md#a-complete-program
// This file shows the options without approvals, `activities` for custom frames, the refusals
// before a run starts, the configuration errors the plugin throws at start-up, and several
// agents in one app, each resumed only on its own route.
import { defineAgent, LugosConfigError, type Tool } from '@lugos/core'
import { type LugosOptions, lugos } from '@lugos/elysia'
import { createApprovals, memoryApprovalStore } from '@lugos/hitl'
import { fakeModel } from '@lugos/testing'
import { Elysia } from 'elysia'
import { describe, expect, it } from 'vitest'

type Frame = { readonly type: string; readonly [key: string]: unknown }

/** The JSON events of an AG-UI stream: one `data: <json>` frame per event. */
const framesOf = async (response: Response) =>
  (await response.text())
    .split('\n\n')
    .filter((frame) => frame !== '')
    .map((frame): Frame => JSON.parse(frame.slice('data: '.length)))

/** A new-run body as an AG-UI client sends it. */
const runBody = (question: string) =>
  JSON.stringify({
    threadId: 'thread-1',
    runId: 'browser-run-1',
    messages: [{ id: 'm1', role: 'user', content: question }],
    tools: [],
    context: [],
  })

describe('serve an agent over HTTP', () => {
  it('given an agent with a lookup tool mounted under /ai with an activities function, when a browser posts a question, then the stream runs from RUN_STARTED to RUN_FINISHED with success, carries the answer and an ACTIVITY_SNAPSHOT for the tool result, and an unknown agent gets 404 with no stream', async () => {
    const lookup: Tool = {
      name: 'lookup',
      description: 'Finds an article by its slug.',
      inputSchema: { type: 'object', properties: { slug: { type: 'string' } } },
      effect: 'read', // a read tool runs without approval
      execute: () => ({ title: 'Harbour festival', words: 812 }),
    }
    const reader = defineAgent({
      name: 'reader',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'call-1', name: 'lookup', input: '{"slug":"harbour"}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
        [
          { type: 'text-delta', delta: 'It has 812 words.' },
          { type: 'finish', finishReason: { unified: 'stop' } },
        ],
      ]),
      tools: [lookup],
      budget: { maxSteps: 4 },
    })
    const options: LugosOptions = {
      agents: { reader },
      // The run's input is the last user message: user content, never instructions.
      start: ({ body }) => {
        const last = body.messages.findLast((message) => message.role === 'user')
        return typeof last?.content === 'string'
          ? { input: last.content }
          : new Response('No question.', { status: 400 })
      },
      // Custom frames for your front end, here a card for each tool result.
      activities: (event) =>
        event.type === 'tool.result'
          ? {
              messageId: `card-${event.result.callId}`,
              activityType: 'tool-card',
              content: { tool: event.result.name },
            }
          : undefined,
      prefix: '/ai',
    }
    const app = new Elysia().use(lugos(options))
    const post = (agent: string, body: string) =>
      app.handle(
        new Request(`http://localhost/ai/agents/${agent}/runs`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
          body,
        }),
      )

    const response = await post('reader', runBody('How long is the harbour article?'))

    expect(response.headers.get('content-type')).toBe('text/event-stream')
    const frames = await framesOf(response)
    expect(frames[0]).toMatchObject({
      type: 'RUN_STARTED',
      threadId: 'thread-1',
      runId: 'browser-run-1',
    })
    expect(frames).toContainEqual(
      expect.objectContaining({
        type: 'ACTIVITY_SNAPSHOT',
        messageId: 'card-call-1',
        activityType: 'tool-card',
        content: { tool: 'lookup' },
      }),
    )
    expect(frames).toContainEqual(
      expect.objectContaining({ type: 'TEXT_MESSAGE_CONTENT', delta: 'It has 812 words.' }),
    )
    expect(frames.at(-1)).toMatchObject({ type: 'RUN_FINISHED', outcome: { type: 'success' } })

    // Before a run starts, a refusal is an HTTP status with no event stream.
    const unknown = await post('ghost', runBody('Hello?'))
    expect(unknown.status).toBe(404)
    expect(unknown.headers.get('content-type')).not.toBe('text/event-stream')
    expect((await post('reader', JSON.stringify({ messages: 'not AG-UI' }))).status).toBe(400)
  })

  it('FR-EL7: given approvals missing actor, canAnswer or assign, two agents with the same name, and a plugin without approvals, when the plugin is built, then a browser runs an unknown agent name, asks for GET /approvals, sends a resume and runs an agent that interrupts, then each missing hook and the shared name throw LugosConfigError naming them, the unknown agent gets 404 with no event stream, and without approvals the queue is 404, the resume 400 and the run ends with RUN_ERROR interrupt_not_recorded', async () => {
    const desk = createApprovals({ store: memoryApprovalStore(), clock: { now: () => Date.now() } })
    const hooks = {
      actor: () => 'editor',
      canAnswer: () => true,
      assign: () => ({ assignees: ['editor'], ttlMs: 86_400_000 }),
    }
    // Approvals fail closed: each hook is required.
    for (const missing of ['actor', 'canAnswer', 'assign'] as const) {
      const { [missing]: _, ...rest } = hooks
      // @ts-expect-error a hook is missing: the type refuses it too
      const build = () => lugos({ agents: {}, start: () => ({}), approvals: { desk, ...rest } })
      expect(build).toThrow(LugosConfigError)
      expect(build).toThrow(`approvals.${missing}`)
    }

    // A stored run records its agent's name, so two agents sharing one would accept each
    // other's resumes.
    const twin = () => defineAgent({ name: 'twin', model: fakeModel([]), budget: { maxSteps: 2 } })
    const shared = () => lugos({ agents: { first: twin(), second: twin() }, start: () => ({}) })
    expect(shared).toThrow(LugosConfigError)
    expect(shared).toThrow("'twin'")

    // A plugin without approvals.
    const publish: Tool = {
      name: 'publish',
      description: 'Publish an article.',
      inputSchema: { type: 'object' },
      effect: 'write',
      needsApproval: true,
      execute: () => 'published',
    }
    const writer = defineAgent({
      name: 'writer',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'call-1', name: 'publish', input: '{}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
      ]),
      tools: [publish],
      budget: { maxSteps: 4 },
    })
    // Without prefix, the routes sit at the root of the app: POST /agents/<name>/runs, and with
    // approvals GET /approvals.
    const app = new Elysia().use(
      lugos({ agents: { writer }, start: () => ({ input: 'Publish.' }) }),
    )
    const post = (body: object) =>
      app.handle(
        new Request('http://localhost/agents/writer/runs', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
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

    // Nobody could answer the request, so the run must not look resumable.
    const served = await post({})
    expect(served.status).toBe(200)
    const frames = await framesOf(served)
    expect(frames.at(-1)).toMatchObject({ type: 'RUN_ERROR', code: 'interrupt_not_recorded' })
    expect(frames.map((frame) => frame.type)).not.toContain('RUN_FINISHED')

    const resume = [{ interruptId: 'any', status: 'resolved', payload: { answer: 'approved' } }]
    expect((await post({ resume })).status).toBe(400)
    expect((await app.handle(new Request('http://localhost/approvals'))).status).toBe(404)

    // An agent name the plugin does not serve: a status, never an event stream.
    const unknown = await app.handle(
      new Request('http://localhost/agents/ghost/runs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ threadId: 't', runId: 'r', messages: [], tools: [], context: [] }),
      }),
    )
    expect(unknown.status).toBe(404)
    expect(unknown.headers.get('content-type')).not.toBe('text/event-stream')
  })

  it('given two agents with approvals, a writer and a translator, when a resume of the writer’s run is posted to the translator’s route, then it gets 404, the request stays pending and no tool runs; the same resume on the writer’s route runs the writer’s tool', async () => {
    const ran: string[] = []
    const publishing = (agent: string): Tool => ({
      name: 'publish',
      description: 'Publish an article.',
      inputSchema: { type: 'object' },
      effect: 'write',
      needsApproval: true,
      execute: () => {
        ran.push(agent)
        return 'published'
      },
    })
    // Both agents have a tool named publish: a run must never resume with the other's tools.
    const agentOf = (name: string) =>
      defineAgent({
        name,
        model: fakeModel([
          [
            { type: 'tool-call', callId: 'call-1', name: 'publish', input: '{}' },
            { type: 'finish', finishReason: { unified: 'tool-calls' } },
          ],
          [
            { type: 'text-delta', delta: 'Done.' },
            { type: 'finish', finishReason: { unified: 'stop' } },
          ],
        ]),
        tools: [publishing(name)],
        budget: { maxSteps: 4 },
      })
    const desk = createApprovals({ store: memoryApprovalStore(), clock: { now: () => Date.now() } })
    const app = new Elysia().use(
      lugos({
        agents: { writer: agentOf('writer'), translator: agentOf('translator') },
        start: ({ resuming }) => (resuming ? {} : { input: 'Publish the article.' }),
        approvals: {
          desk,
          actor: (request) => request.headers.get('x-user') ?? new Response(null, { status: 401 }),
          canAnswer: (actor) => actor === 'editor',
          assign: () => ({ assignees: ['editor'], ttlMs: 86_400_000 }),
        },
      }),
    )
    const post = (agent: string, user: string, body: object) =>
      app.handle(
        new Request(`http://localhost/agents/${agent}/runs`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-user': user },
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
    await (await post('writer', 'alice', {})).text()
    const [pending] = await desk.queue({ assignee: 'editor' })
    const resume = [
      { interruptId: pending?.requestId, status: 'resolved', payload: { answer: 'approved' } },
    ]

    const wrong = await post('translator', 'editor', { resume })

    expect(wrong.status).toBe(404)
    expect((await desk.get(pending?.requestId ?? ''))?.status).toBe('pending')
    expect(ran).toEqual([])

    const right = await post('writer', 'editor', { resume })

    expect(await right.text()).toContain('"outcome":{"type":"success"}')
    expect(ran).toEqual(['writer'])
  })
})

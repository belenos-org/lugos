// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: let the model ask the user a question through a form (an elicitation, `askTool()` of
// `@lugos/hitl`), and take the answer through an AG-UI resume. No guide runs this over HTTP.
// The interrupt has `reason: 'elicitation'`; its asker answers with MCP's `ElicitResult`:
// `{ action: 'accept', content }`, `{ action: 'decline' }` or `{ action: 'cancel' }`.
import { defineAgent } from '@lugos/core'
import { lugos } from '@lugos/elysia'
import { askTool, createApprovals, memoryApprovalStore } from '@lugos/hitl'
import { fakeModel } from '@lugos/testing'
import { Elysia } from 'elysia'
import { describe, expect, it } from 'vitest'

type Frame = {
  readonly type: string
  readonly outcome?: { readonly type: string; readonly interrupts?: readonly { id: string }[] }
  readonly [key: string]: unknown
}

/** The MCP form the model asks with: a required title and a required number of copies. */
const FORM = {
  type: 'object',
  properties: {
    title: { type: 'string', minLength: 1 },
    copies: { type: 'integer', minimum: 1 },
  },
  required: ['title', 'copies'],
}

/** A bookshop app whose model asks which book to order, then thanks the user. */
function bookshop() {
  const consulted: string[] = []
  const assistant = defineAgent({
    name: 'assistant',
    model: fakeModel([
      [
        {
          type: 'tool-call',
          callId: 'call-ask',
          name: 'ask',
          input: JSON.stringify({
            message: 'Which book, and how many copies?',
            requestedSchema: FORM,
          }),
        },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
      [
        { type: 'text-delta', delta: 'Thank you.' },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
    ]),
    tools: [askTool()],
    budget: { maxSteps: 4 },
  })
  const app = new Elysia().use(
    lugos({
      agents: { assistant },
      start: ({ resuming }) => (resuming ? {} : { input: 'I want to order a book.' }),
      approvals: {
        desk: createApprovals({ store: memoryApprovalStore(), clock: { now: () => Date.now() } }),
        actor: (request) => request.headers.get('x-user') ?? new Response(null, { status: 401 }),
        // The application's policy, asked only once every check of the answer has passed.
        canAnswer: (actor) => {
          consulted.push(actor)
          return true
        },
        // Tool approvals go to editors; a question goes to its asker, whatever this returns.
        assign: () => ({ assignees: ['editor'], ttlMs: 3_600_000 }),
      },
    }),
  )
  const post = async (user: string, body: object) => {
    const response = await app.handle(
      new Request('http://localhost/agents/assistant/runs', {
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
    const text = response.ok ? await response.text() : ''
    const frames = text
      .split('\n\n')
      .filter((frame) => frame !== '')
      .map((frame): Frame => JSON.parse(frame.slice('data: '.length)))
    return { status: response.status, frames, finished: frames.at(-1) }
  }
  const answer = (user: string, interruptId: string, entry: object) =>
    post(user, { resume: [{ interruptId, ...entry }] })
  /** The tool results the model received after the answer. */
  const toolResults = (frames: readonly Frame[]) =>
    frames.filter((frame) => frame.type === 'TOOL_CALL_RESULT').map((frame) => frame.content)
  return { app, post, answer, toolResults, consulted }
}

describe('ask the user through a form', () => {
  it("given an agent with askTool, when alice's run asks a question and alice accepts with content the form accepts, or declines, cancels, or cancels the whole interrupt in other runs, then the interrupt is an elicitation for alice alone, someone else gets 403, content that breaks the form and answers that are not an ElicitResult get 400, all before canAnswer is asked, the accepted answer reaches the model, and a decline or a cancel reaches it as a denied result whose message is declined or cancelled", async () => {
    const shop = bookshop()

    const run = await shop.post('alice', {})

    expect(run.finished).toMatchObject({
      type: 'RUN_FINISHED',
      outcome: {
        type: 'interrupt',
        interrupts: [{ reason: 'elicitation', message: 'Which book, and how many copies?' }],
      },
    })
    const queue = await shop.app.handle(
      new Request('http://localhost/approvals', { headers: { 'x-user': 'alice' } }),
    )
    const id = run.finished?.outcome?.interrupts?.[0]?.id ?? ''
    // The question is assigned to its asker, not to assign's editors.
    expect(await queue.json()).toEqual([
      expect.objectContaining({ requestId: id, assignees: ['alice'], status: 'pending' }),
    ])

    const accept = (content: object) => ({
      status: 'resolved',
      payload: { action: 'accept', content },
    })
    // Only the asker may answer, even when canAnswer would consent.
    expect((await shop.answer('editor', id, accept({ title: 'Dune', copies: 2 }))).status).toBe(403)
    // The content is checked against the form: `copies` must be an integer.
    expect((await shop.answer('alice', id, accept({ title: 'Dune', copies: '2' }))).status).toBe(
      400,
    )

    // The answer is MCP's ElicitResult and nothing else: a decline with content, the bare
    // content, or a tool approval's payload get 400.
    const malformed = [
      { action: 'decline', content: { title: 'Dune', copies: 2 } },
      { title: 'Dune', copies: 2 },
      { answer: 'approved' },
    ]
    for (const payload of malformed) {
      expect((await shop.answer('alice', id, { status: 'resolved', payload })).status).toBe(400)
    }

    expect(shop.consulted).toEqual([]) // all refused before the policy is asked

    const answered = await shop.answer('alice', id, accept({ title: 'Dune', copies: 2 }))

    expect(answered.status).toBe(200)
    expect(shop.toolResults(answered.frames)).toEqual([
      JSON.stringify({ action: 'accept', content: { title: 'Dune', copies: 2 } }),
    ])
    expect(answered.finished).toMatchObject({ outcome: { type: 'success' } })

    // She may also decline the question, cancel it, or cancel the whole interrupt: the run goes
    // on and the model receives a denied result.
    const answers = [
      [{ status: 'resolved', payload: { action: 'decline' } }, 'declined'],
      [{ status: 'resolved', payload: { action: 'cancel' } }, 'cancelled'],
      [{ status: 'cancelled' }, 'cancelled'],
    ] as const
    for (const [entry, message] of answers) {
      const other = bookshop()
      const asked = await other.post('alice', {})
      const question = asked.finished?.outcome?.interrupts?.[0]?.id ?? ''

      const reply = await other.answer('alice', question, entry)

      expect(other.toolResults(reply.frames)).toEqual([JSON.stringify({ code: 'denied', message })])
      expect(reply.finished).toMatchObject({ outcome: { type: 'success' } })
    }
  })
})

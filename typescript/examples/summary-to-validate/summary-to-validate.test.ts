// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-E3: an editor validates a summary from the A2UI approval surface. The official AG-UI client
// runs the summarizer until it asks to publish; the server then restarts, reading its approval
// store back from JSON text; the editor's action on the surface becomes a resume. The server's
// clock is fixed at 2200-01-01, because the client compares `expiresAt` with the real time; the
// late answer is a raw request, which the client would refuse to send.
import { type BaseEvent, buildResumeArray, HttpAgent, type RunAgentParameters } from '@ag-ui/client'
import { checkMessages } from '@lugos/a2ui'
import type { ModelStreamPart } from '@lugos/core'
import { memoryApprovalStore } from '@lugos/hitl'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { PUBLISH_TOOL, REVIEW_TTL_MS, summaryAgent, summaryApp } from './app.ts'
import { catalog } from './catalog.ts'
import { approvalSurface, entryForAction, type SurfaceAction } from './surface.ts'

/** 2200-01-01T00:00:00Z. */
const FUTURE = Date.UTC(2200, 0, 1)
const ORIGIN = 'http://summary.test'
const RUNS = `${ORIGIN}/agents/summarizer/runs`
const ARTICLE = 'The Orvane Library Cooperative extends its loans to four weeks from March.'
const DRAFT = 'Loans now last four weeks.'
const EDITED = 'From March, Orvane loans last four weeks instead of three.'
const REASON = 'The start date is missing from the first sentence.'

/** The test's stand-in for the application's session: the role in an `x-role` header. */
const roleOf = (request: Request) => request.headers.get('x-role') ?? undefined

type Fields = { readonly [key: string]: unknown }
const isRecord = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : [])

const finish = (unified: 'tool-calls' | 'stop'): ModelStreamPart => ({
  type: 'finish',
  finishReason: { unified },
  usage: { inputTokens: 20, outputTokens: 10 },
})

/** The model drafts a summary and asks to publish it, then ends with one sentence. */
const script = (): ModelStreamPart[][] => [
  [
    {
      type: 'tool-call',
      callId: 'call-publish',
      name: PUBLISH_TOOL,
      input: JSON.stringify({ summary: DRAFT }),
    },
    finish('tool-calls'),
  ],
  [{ type: 'text-delta', delta: 'Done.' }, finish('stop')],
]

/** Runs the client once; rejects when the stream fails the client's verification. */
async function runClient(client: HttpAgent, parameters: RunAgentParameters) {
  const events: BaseEvent[] = []
  const failures: Error[] = []
  await client.runAgent(parameters, {
    onEvent: ({ event }) => {
      events.push(event)
    },
    onRunFailed: ({ error }) => {
      failures.push(error)
    },
  })
  const [failure] = failures
  if (failure !== undefined) throw failure
  return events
}

/** The events of a raw response, verified by the official client replaying its body. */
async function verified(response: Response): Promise<readonly BaseEvent[]> {
  expect(response.headers.get('content-type')).toBe('text/event-stream')
  const text = await response.text()
  const replay = new HttpAgent({
    url: RUNS,
    threadId: 'replay',
    fetch: async () => new Response(text, { headers: { 'content-type': 'text/event-stream' } }),
  })
  return runClient(replay, { runId: 'replay' })
}

/**
 * Stands in for an A2UI renderer: the user edits the surface's data model, then presses
 * `buttonId`; the action event comes back with its context bindings resolved.
 */
function press(operations: unknown, buttonId: string, edits: Fields): SurfaceAction {
  const [message] = listOf(operations)
  const surface = isRecord(message) ? message.createSurface : undefined
  const data = { ...(isRecord(surface) && isRecord(surface.dataModel) ? surface.dataModel : {}) }
  Object.assign(data, edits)
  const button = listOf(isRecord(surface) ? surface.components : undefined)
    .filter(isRecord)
    .find((component) => component.id === buttonId)
  const event = isRecord(button) && isRecord(button.action) ? button.action.event : undefined
  if (!isRecord(event) || typeof event.name !== 'string') throw new Error(`no ${buttonId} action`)
  const context = Object.fromEntries(
    Object.entries(isRecord(event.context) ? event.context : {}).map(([key, value]) => [
      key,
      isRecord(value) && typeof value['@path'] === 'string' ? data[value['@path'].slice(1)] : value,
    ]),
  )
  return { name: event.name, context }
}

/**
 * A summary run interrupted through the official client, on a server whose approval store and
 * app `restart` rebuilds from the store's JSON text, with a clock at `now`.
 */
async function interruptedRun(label: string) {
  const published: string[] = []
  const model = fakeModel(script())
  const agent = summaryAgent({
    model,
    publish: (summary) => {
      published.push(summary)
    },
    clock: fixedClock(FUTURE),
    ids: sequentialIds(`${label}-`),
  })
  let store = memoryApprovalStore()
  let app = summaryApp({ agent, store, clock: fixedClock(FUTURE), roleOf })
  const restart = (now: number) => {
    const text = JSON.stringify(store.toJSON())
    store = memoryApprovalStore.fromJSON(JSON.parse(text))
    app = summaryApp({ agent, store, clock: fixedClock(now), roleOf })
  }
  const client = new HttpAgent({
    url: RUNS,
    threadId: `thread-${label}`,
    headers: { 'x-role': 'editor' },
    fetch: (url, init) => app.handle(new Request(url, init)),
  })
  client.messages.push({ id: 'user-1', role: 'user', content: ARTICLE })
  const events = await runClient(client, { runId: `${label}-1` })

  // The interrupt's activity carries the approval surface, valid by checkMessages, and the
  // interrupt carries the tool's effect.
  const activities = events.filter((event) => String(event.type) === 'ACTIVITY_SNAPSHOT')
  expect(activities).toHaveLength(1)
  const [activity] = activities
  expect(activity).toMatchObject({ activityType: 'a2ui-surface', replace: true })
  const content = activity?.content
  const operations = isRecord(content) ? content.a2ui_operations : undefined
  expect(checkMessages(catalog, operations)).toEqual([])
  expect(events.at(-1)).toMatchObject({
    type: 'RUN_FINISHED',
    outcome: {
      type: 'interrupt',
      interrupts: [
        {
          reason: 'tool_approval',
          toolCallId: 'call-publish',
          metadata: { lugos: { effect: 'write' } },
        },
      ],
    },
  })
  return {
    model,
    published,
    client,
    operations,
    restart,
    records: () => store.toJSON().records,
    handle: (request: Request) => app.handle(request),
  }
}

/** The result of the publish call that the model received last. */
function publishResultSeen(model: ReturnType<typeof fakeModel>) {
  const messages = model.requests.at(-1)?.messages ?? []
  return messages.flatMap((message) =>
    message.role === 'tool'
      ? message.content.flatMap((part) =>
          part.callId === 'call-publish' ? [{ kind: part.kind, output: part.output }] : [],
        )
      : [],
  )
}

describe('summary-to-validate example', () => {
  it('FR-E3: given a summarizer whose publishSummary tool (effect write) needs approval, the plugin with approvals for editor, a time to live and a fixed clock at 2200-01-01, and the approval surface with a TextField bound to /summary and Approve and Deny buttons whose action context holds the requestId, when the client runs it and the example maps an Approve action with an edited summary to resume entries, then in a second run a Deny action with a reason, then in a third run a raw resume answers after the time to live, then the interrupt activity carries the approval surface valid by checkMessages with metadata.lugos.effect write, the approved run calls publishSummary once with the edited summary and ends with success, the denied run never calls it and the model receives the reason, and the late run never calls it and the model receives expired', async () => {
    // Approve with an edited summary, after a restart that reads the store back from JSON.
    const approved = await interruptedRun('approve')
    approved.restart(FUTURE)
    // The surface is rendered from the record: the editor's queue lists it, and the surface
    // rendered from the stored record is the one the client received.
    const [record] = approved.records()
    expect(record).toMatchObject({
      toolName: PUBLISH_TOOL,
      effect: 'write',
      input: { summary: DRAFT },
    })
    if (record === undefined) throw new Error('no record')
    const queue = await approved.handle(
      new Request(`${ORIGIN}/approvals`, { headers: { 'x-role': 'editor' } }),
    )
    expect(await queue.json()).toEqual([record])
    expect(approvalSurface(record)).toEqual({ a2ui_operations: approved.operations })
    const approve = entryForAction(press(approved.operations, 'approve', { summary: EDITED }))
    expect(approve).toEqual({
      interruptId: record.requestId,
      status: 'resolved',
      payload: { answer: 'approved', input: { summary: EDITED } },
    })
    if (approve === undefined) throw new Error('the Approve action maps to nothing')
    const second = await runClient(approved.client, {
      runId: 'approve-2',
      resume: buildResumeArray(approved.client.pendingInterrupts, {
        [approve.interruptId]: { status: approve.status, payload: approve.payload },
      }),
    })
    expect(approved.published).toEqual([EDITED])
    expect(second.at(-1)).toMatchObject({ type: 'RUN_FINISHED', outcome: { type: 'success' } })

    // Deny with a reason.
    const denied = await interruptedRun('deny')
    denied.restart(FUTURE)
    const deny = entryForAction(press(denied.operations, 'deny', { reason: REASON }))
    expect(deny).toMatchObject({
      status: 'resolved',
      payload: { answer: 'denied', reason: REASON },
    })
    if (deny === undefined) throw new Error('the Deny action maps to nothing')
    const third = await runClient(denied.client, {
      runId: 'deny-2',
      resume: buildResumeArray(denied.client.pendingInterrupts, {
        [deny.interruptId]: { status: deny.status, payload: deny.payload },
      }),
    })
    expect(denied.published).toEqual([])
    expect(publishResultSeen(denied.model)).toEqual([
      { kind: 'denied', output: { code: 'denied', message: REASON } },
    ])
    expect(third.at(-1)).toMatchObject({ type: 'RUN_FINISHED', outcome: { type: 'success' } })

    // Late: the server restarts once the time to live has passed; a raw resume answers.
    const late = await interruptedRun('late')
    late.restart(FUTURE + REVIEW_TTL_MS)
    const answer = entryForAction(press(late.operations, 'approve', { summary: EDITED }))
    if (answer === undefined) throw new Error('the Approve action maps to nothing')
    const body = {
      threadId: 'thread-late',
      runId: 'late-2',
      messages: [],
      tools: [],
      context: [],
      resume: [answer],
    }
    const response = await late.handle(
      new Request(RUNS, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-role': 'editor' },
        body: JSON.stringify(body),
      }),
    )
    const fourth = await verified(response)
    expect(late.published).toEqual([])
    expect(publishResultSeen(late.model)).toEqual([
      { kind: 'denied', output: { code: 'denied', message: 'expired' } },
    ])
    expect(fourth.at(-1)).toMatchObject({ type: 'RUN_FINISHED', outcome: { type: 'success' } })
  })
})

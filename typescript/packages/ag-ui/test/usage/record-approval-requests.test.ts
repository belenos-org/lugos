// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: record the approval requests of an interrupted run. When a run interrupts, the handler
// calls `interrupts` with the interrupt events and the request context before it writes
// RUN_FINISHED; the hook stores the requests and returns each one's `expiresAt`. The guide
// records them on an approval desk and shows a handler without the hook (docs/guides/ag-ui.md,
// "A complete program" and "Failure cases"); this file shows what the client reads, with
// activities, and a hook that fails.
import {
  type AguiActivity,
  type AguiRequestContext,
  aguiHandler,
  type InterruptEvent,
  type RecordedInterrupts,
} from '@lugos/ag-ui'
import { type AgentEvent, defineAgent, type Tool } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

const publish: Tool = {
  name: 'publish',
  description: 'Publishes the draft.',
  inputSchema: { type: 'object' },
  effect: 'write',
  needsApproval: true, // every publication waits for a person
  execute: () => ({ published: true }),
}
const lookup: Tool = {
  name: 'lookup',
  description: 'Reads the draft.',
  inputSchema: { type: 'object' },
  effect: 'read',
  execute: () => ({ words: 120 }),
}

/** A run whose reply calls both tools: publish needs approval, and beforeTool asks about lookup. */
const editor = () =>
  defineAgent({
    name: 'editor',
    instructions: 'SECRET instructions',
    model: fakeModel([
      [
        { type: 'tool-call', callId: 'call-publish', name: 'publish', input: '{}' },
        { type: 'tool-call', callId: 'call-lookup', name: 'lookup', input: '{}' },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
    ]),
    tools: [publish, lookup],
    budget: { maxSteps: 4 },
    middleware: [
      {
        beforeTool: (_ctx, call) =>
          call.name === 'lookup'
            ? { kind: 'interrupt', reason: 'May I read the draft?' }
            : { kind: 'proceed' },
      },
    ],
  })

/** One approval card per request, shown in the page before the run ends. */
const approvalCard = (event: AgentEvent): AguiActivity | undefined =>
  event.type === 'interrupt'
    ? {
        messageId: `approval-${event.request.requestId}`,
        activityType: 'approval-card',
        content: { requestId: event.request.requestId, tool: event.request.call?.name },
      }
    : undefined

const post = (handle: (request: Request) => Promise<Response>) =>
  handle(
    new Request('http://localhost/agents/editor/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        threadId: 'thread-1',
        runId: 'run-1',
        messages: [{ id: 'm1', role: 'user', content: 'Publish my draft.' }],
      }),
    }),
  )

const eventsOf = async (response: Response) =>
  (await response.text())
    .split('\n\n')
    .filter((frame) => frame.startsWith('data: '))
    .map((frame): { type: string; [key: string]: unknown } =>
      JSON.parse(frame.slice('data: '.length)),
    )

describe('recording approval requests', () => {
  it('given a run that interrupts on two tool calls, when it is served with an interrupts hook, then the hook gets both requests and the request context, and RUN_FINISHED lists one interrupt per request with its recorded expiry and effect, after the approval cards', async () => {
    const stored: { events: readonly InterruptEvent[]; ctx: AguiRequestContext }[] = []
    const handle = aguiHandler({
      agent: editor(),
      start: () => ({ input: 'Publish my draft.' }),
      activities: approvalCard,
      interrupts: (events, ctx): RecordedInterrupts => {
        stored.push({ events, ctx })
        // Your store writes each request and returns when it expires, by requestId.
        return Object.fromEntries(
          events.map((event, index) => [
            event.request.requestId,
            { expiresAt: `2200-01-0${index + 1}T00:00:00.000Z` },
          ]),
        )
      },
    })

    const events = await eventsOf(await post(handle))

    expect(stored).toHaveLength(1)
    const [{ events: interrupts, ctx } = { events: [], ctx: undefined }] = stored
    expect(ctx?.body).toMatchObject({ threadId: 'thread-1', runId: 'run-1' })
    // beforeTool is asked before needsApproval, so the lookup's request comes first.
    const [asked, approval] = interrupts.map((event) => event.request)
    expect(events.at(-1)).toEqual({
      type: 'RUN_FINISHED',
      threadId: 'thread-1',
      runId: 'run-1',
      outcome: {
        type: 'interrupt',
        interrupts: [
          {
            id: asked?.requestId, // the interruptId the client answers with
            reason: 'tool_approval',
            message: 'May I read the draft?',
            toolCallId: 'call-lookup',
            expiresAt: '2200-01-01T00:00:00.000Z',
            metadata: { lugos: { effect: 'read' } },
          },
          {
            id: approval?.requestId,
            reason: 'tool_approval',
            message: approval?.reason,
            toolCallId: 'call-publish',
            expiresAt: '2200-01-02T00:00:00.000Z',
            metadata: { lugos: { effect: 'write' } },
          },
        ],
      },
      metadata: { lugos: { stopReason: 'interrupted' } },
    })
    expect(events.slice(-3, -1)).toEqual(
      [asked, approval].map((request) => ({
        type: 'ACTIVITY_SNAPSHOT',
        messageId: `approval-${request?.requestId}`,
        activityType: 'approval-card',
        content: { requestId: request?.requestId, tool: request?.call?.name },
      })),
    )
    // The run state the hook received never reaches the client.
    expect(JSON.stringify(events)).not.toContain('SECRET')
  })

  it('FR-AG5: given a run that interrupts with an approval card per request, served with an interrupts hook that fails and then with no interrupts hook at all, when the run interrupts, then the stream ends with RUN_ERROR interrupt_not_recorded and shows neither an interrupt nor an approval card', async () => {
    const failing = aguiHandler({
      agent: editor(),
      start: () => ({ input: 'Publish my draft.' }),
      activities: approvalCard,
      interrupts: async () => {
        throw new Error('the approval store is down')
      },
    })
    const withoutHook = aguiHandler({
      agent: editor(),
      start: () => ({ input: 'Publish my draft.' }),
      activities: approvalCard,
    })

    for (const handle of [failing, withoutHook]) {
      const events = await eventsOf(await post(handle))

      // An interrupt that nobody can answer must not look resumable.
      expect(events.at(-1)).toEqual({
        type: 'RUN_ERROR',
        message: 'The run failed (interrupt_not_recorded).',
        code: 'interrupt_not_recorded',
      })
      expect(events.map((event) => event.type)).not.toContain('ACTIVITY_SNAPSHOT')
      expect(events.map((event) => event.type)).not.toContain('RUN_FINISHED')
    }
  })
})

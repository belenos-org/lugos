// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: serve a durable run, whose state is saved at each save point so that it survives a
// crash. `start` returns a `SavePort` as `durable` (in an application, the one the approval desk
// of @lugos/hitl or its own run store gives); the run's record is created before RUN_STARTED is
// written. When a process died after a run paused but before its requests were recorded, the
// `resume` hook answers `{ unrecorded, runId }`: the handler records them through `interrupts`
// and streams the interrupt outcome, and nothing runs. The README describes it
// (packages/ag-ui/README.md, "Durable runs").
import {
  type AguiRequestContext,
  type AguiUnrecorded,
  aguiHandler,
  type InterruptEvent,
} from '@lugos/ag-ui'
import { defineAgent, type JournalEntry, type Save, type SavePort, type Tool } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

/** A save port over an in-memory record; it logs each save and answers on the next macrotask. */
function memorySavePort(
  log: string[],
  journal: readonly JournalEntry[] = [],
): SavePort & { readonly saves: Save[] } {
  const saves: Save[] = []
  return {
    journal,
    saves,
    async save(save) {
      saves.push(save)
      log.push(`save ${save.point}`)
      await new Promise((resolve) => setTimeout(resolve, 0))
      return { kind: 'ok' }
    },
  }
}

const publish: Tool = {
  name: 'publish',
  description: 'Publishes the draft.',
  inputSchema: { type: 'object' },
  effect: 'write',
  needsApproval: true,
  execute: () => ({ published: true }),
}

const posted = (body: object) =>
  new Request('http://localhost/agents/editor/runs', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ threadId: 'thread-1', messages: [], ...body }),
  })

describe('serving a durable run', () => {
  it('given a start hook that returns a save port as durable, when a client starts a run, then the run is saved as created before the client reads RUN_STARTED', async () => {
    const log: string[] = []
    const durable = memorySavePort(log)
    const handle = aguiHandler({
      agent: defineAgent({
        name: 'editor',
        model: fakeModel([
          [
            { type: 'text-delta', delta: 'Done.' },
            { type: 'finish', finishReason: { unified: 'stop' } },
          ],
        ]),
        budget: { maxSteps: 2 },
      }),
      start: () => ({ input: 'Summarise my draft.', durable }),
    })

    const reader = (await handle(posted({ runId: 'run-1' }))).body?.getReader()
    const first = await reader?.read()
    log.push(new TextDecoder().decode(first?.value).slice(0, 'data: {"type":"RUN_STARTED"'.length))
    for (let chunk = await reader?.read(); chunk && !chunk.done; chunk = await reader?.read()) {}

    // The record exists before the client learns of the run.
    expect(log[0]).toBe('save created')
    expect(log.indexOf('data: {"type":"RUN_STARTED"')).toBeGreaterThan(0)
    expect(durable.saves.at(-1)).toMatchObject({ point: 'end', end: { stopReason: 'end' } })
  })

  it('given a durable run that paused but whose requests were never recorded, when the client sends a resume and the hook answers unrecorded, then the interrupts hook records them with this request, the client reads the interrupt outcome, and no model call is made', async () => {
    const log: string[] = []
    const durable = memorySavePort(log)
    const model = fakeModel([
      [
        { type: 'tool-call', callId: 'call-1', name: 'publish', input: '{}' },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
    ])
    const recorded: { events: readonly InterruptEvent[]; runId: string }[] = []
    let storeUp = false
    const options = {
      agent: defineAgent({ name: 'editor', model, tools: [publish], budget: { maxSteps: 2 } }),
      start: () => ({ input: 'Publish my draft.', durable }),
      interrupts: (events: readonly InterruptEvent[], { body }: AguiRequestContext) => {
        // The approval store is down the first time: the requests stay unrecorded.
        if (!storeUp) throw new Error('the approval store is down')
        recorded.push({ events, runId: body.runId })
        return Object.fromEntries(
          events.map((event) => [
            event.request.requestId,
            { expiresAt: '2200-01-01T00:00:00.000Z' },
          ]),
        )
      },
    }
    const failed = await (await aguiHandler(options)(posted({ runId: 'run-1' }))).text()
    expect(failed).toContain('"code":"interrupt_not_recorded"')

    // Later, the durable record still holds the paused state and its requests.
    const saved = durable.saves.find((save) => save.point === 'interrupt')
    if (saved === undefined || !('state' in saved)) throw new Error('no interrupt save')
    const { state } = saved
    storeUp = true
    const handle = aguiHandler({
      ...options,
      resume: (): AguiUnrecorded => ({
        unrecorded: state.approvals.map((request) => ({ type: 'interrupt', request, state })),
        runId: state.runId,
      }),
    })

    const text = await (
      await handle(posted({ runId: 'run-2', resume: [{ interruptId: 'any', status: 'resolved' }] }))
    ).text()
    const frames = text
      .split('\n\n')
      .filter((frame) => frame.startsWith('data: '))
      .map((frame) => JSON.parse(frame.slice('data: '.length)))

    expect(recorded).toEqual([
      {
        events: state.approvals.map((request) => ({ type: 'interrupt', request, state })),
        runId: 'run-2',
      },
    ])
    expect(frames).toMatchObject([
      { type: 'RUN_STARTED', runId: 'run-2', metadata: { lugos: { runId: state.runId } } },
      {
        type: 'RUN_FINISHED',
        runId: 'run-2',
        outcome: {
          type: 'interrupt',
          interrupts: [
            { id: state.approvals[0]?.requestId, reason: 'tool_approval', toolCallId: 'call-1' },
          ],
        },
      },
    ])
    expect(frames).toHaveLength(2)
    expect(model.requests).toHaveLength(1)
  })

  it('given a durable run whose process died while a write tool ran, when the client resumes it from its last checkpoint, then the client reads an outcome_unknown interrupt with the idempotency key the tool received, and the tool does not run again', async () => {
    const keys: string[] = []
    const send: Tool = {
      name: 'send_invoice',
      description: 'Sends the invoice.',
      inputSchema: { type: 'object' },
      effect: 'write',
      execute: (_input, ctx) => {
        keys.push(ctx.idempotencyKey)
        return { sent: true }
      },
    }
    const agent = defineAgent({
      name: 'billing',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'call-1', name: 'send_invoice', input: '{}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
        [
          { type: 'text-delta', delta: 'Sent.' },
          { type: 'finish', finishReason: { unified: 'stop' } },
        ],
      ]),
      tools: [send],
      budget: { maxSteps: 4 },
    })
    const first = memorySavePort([])
    const interrupts = (events: readonly InterruptEvent[]) =>
      Object.fromEntries(
        events.map((event) => [event.request.requestId, { expiresAt: '2200-01-01T00:00:00.000Z' }]),
      )
    await (
      await aguiHandler({
        agent,
        start: () => ({ input: 'Send the invoice.', durable: first }),
        interrupts,
      })(posted({ runId: 'run-1' }))
    ).text()
    // The record as a crash right after the tool call began would have left it: the checkpoint
    // of the reply, and a journal entry with no outcome.
    const checkpoint = first.saves.find((save) => save.point === 'reply')
    const begin = first.saves.find((save) => save.point === 'begin')
    if (checkpoint === undefined || !('state' in checkpoint)) throw new Error('no checkpoint')
    if (begin === undefined || !('entry' in begin)) throw new Error('no begin save')
    const key = begin.entry.key
    const handle = aguiHandler({
      agent,
      start: () => ({ input: 'Send the invoice.' }),
      interrupts,
      // The resume runs over the claimed record: its own save port, with the stored journal.
      resume: () => ({
        resume: checkpoint.state,
        approvals: {},
        durable: memorySavePort([], [{ key }]),
      }),
    })

    const text = await (
      await handle(
        posted({ runId: 'run-2', resume: [{ interruptId: 'recover', status: 'resolved' }] }),
      )
    ).text()
    const last = JSON.parse(text.trim().split('\n\n').at(-1)?.slice('data: '.length) ?? '{}')

    expect(last).toMatchObject({
      type: 'RUN_FINISHED',
      outcome: {
        type: 'interrupt',
        interrupts: [
          {
            reason: 'outcome_unknown',
            message: 'send_invoice may have run: its outcome is unknown',
            toolCallId: 'call-1',
            // Approved, the tool runs again with this key, so it can tell a repeat.
            metadata: { lugos: { effect: 'write', idempotencyKey: key } },
          },
        ],
      },
    })
    expect(keys).toEqual([key])
  })
})

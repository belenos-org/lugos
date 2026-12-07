// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Durable runs over AG-UI (ADR 0008, section 8): FR-DU4, through the package's entry point, the
// official client and save port doubles, never a run store. Interrupts expire in 2200, since the
// client compares with real time.
import type { JournalEntry, Tool } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import {
  type AguiRequestContext,
  type AguiStartContext,
  aguiHandler,
  type InterruptEvent,
} from '../../src/index.ts'
import { type Handler, parseFrames, runRecorded } from '../support/client.ts'
import { reply, scripted, tool } from '../support/runs.ts'
import { savePort } from '../support/save-port.ts'

const EXPIRES_AT = '2200-01-02T00:00:00.000Z'

/** Passes `handler`'s response on, pushing the type of each frame into `log` as it goes by. */
function tapped(handler: Handler, log: unknown[]): Handler {
  return async (request) => {
    const response = await handler(request)
    const decoder = new TextDecoder()
    const body = response.body?.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          for (const frame of parseFrames(decoder.decode(chunk))) log.push(frame.type)
          controller.enqueue(chunk)
        },
      }),
    )
    return new Response(body, { status: response.status, headers: response.headers })
  }
}

describe('FR-DU4', () => {
  it("FR-DU4: given aguiHandler with a start returning a save port double as durable; a resume hook returning another double, then { unrecorded: events, runId }; a run that interrupts with an unknown-outcome request; a start that also returns a durable when resuming, when the client runs a new run, resumes the interrupted one, then sends a resume answered unrecorded, then the first double's created save comes before the RUN_STARTED frame is written; the unknown-outcome run ends with RUN_FINISHED outcome interrupt and one interrupt { id: requestId, reason: 'outcome_unknown', message, toolCallId } with metadata.lugos.effect: 'write' and metadata.lugos.idempotencyKey equal to the key; the resumed run saves through the resume's double, never start's; on unrecorded, the interrupts hook receives those events and the request context, the stream ends with the interrupt outcome listing them, and no model call is made; each event passes the schema; the client completes the streams", async () => {
    const executed: string[] = []
    const publish: Tool = {
      ...tool('publish'),
      effect: 'write',
      execute: (_input, ctx) => {
        executed.push(ctx.idempotencyKey)
        return { published: true }
      },
    }
    const { agent, model } = scripted(
      [reply([], [{ callId: 'call-publish', name: 'publish' }]), reply(['Published.'])],
      { tools: [publish] },
    )
    const log: unknown[] = []
    const first = savePort('first', log)
    const starts: AguiStartContext[] = []
    const start = (ctx: AguiStartContext) => {
      starts.push(ctx)
      return { input: 'Publish it.', durable: first }
    }
    const seen: { events: readonly InterruptEvent[]; ctx: AguiRequestContext }[] = []
    const interrupts = (events: readonly InterruptEvent[], ctx: AguiRequestContext) => {
      seen.push({ events, ctx })
      return Object.fromEntries(
        events.map((event) => [event.request.requestId, { expiresAt: EXPIRES_AT }]),
      )
    }

    // A new durable run: its first save point is applied before anything is streamed.
    const created = await runRecorded(tapped(aguiHandler({ agent, start, interrupts }), log), {
      threadId: 't1',
      runId: 'r1',
    })
    // A frame written before the created save was answered would pass during the double's wait.
    expect(log.slice(0, 2)).toEqual(['first:created', 'first:created:done'])
    expect(log.find((entry) => typeof entry === 'string' && !entry.startsWith('first:'))).toBe(
      'RUN_STARTED',
    )
    expect(created.client.events.at(-1)).toMatchObject({ outcome: { type: 'success' } })
    expect(executed).toHaveLength(1)
    const runId = created.frames[0]?.type === 'RUN_STARTED' && created.frames[0].metadata
    expect(runId).toMatchObject({ lugos: { runId: expect.any(String) } })

    // The store as a process that died after publish's begin would have left it.
    const checkpoint = first.saves.find((save) => save.point === 'reply')
    const begin = first.saves.find((save) => save.point === 'begin')
    if (checkpoint === undefined || !('state' in checkpoint)) throw new Error('no checkpoint')
    if (begin === undefined || !('entry' in begin)) throw new Error('no begin save')
    const journal: JournalEntry[] = [{ key: begin.entry.key }]
    const firstSaves = first.saves.length

    // The resume recovers it: start, asked when resuming, also gives a durable, never used.
    const second = savePort('second', log, journal)
    const resumeBody = [{ interruptId: 'recover', status: 'resolved' as const }]
    const recovered = await runRecorded(
      aguiHandler({
        agent,
        start,
        interrupts,
        resume: ({ request, body }) => ({
          ...start({ request, body, resuming: true }),
          resume: checkpoint.state,
          approvals: {},
          durable: second,
        }),
      }),
      { threadId: 't1', runId: 'r2' },
      { resume: resumeBody },
    )
    expect(starts.map((ctx) => ctx.resuming)).toEqual([false, true])
    expect(first.saves).toHaveLength(firstSaves)
    expect(second.saves.map((save) => save.point)).toContain('interrupt')
    expect(executed).toHaveLength(1)
    expect(seen).toHaveLength(1)
    const unknown = seen[0]?.events ?? []
    expect(unknown.map((event) => event.request.outcomeUnknown)).toEqual([{ key: begin.entry.key }])
    const interrupt = {
      id: unknown[0]?.request.requestId,
      reason: 'outcome_unknown',
      message: 'publish may have run: its outcome is unknown',
      toolCallId: 'call-publish',
      expiresAt: EXPIRES_AT,
      metadata: { lugos: { effect: 'write', idempotencyKey: begin.entry.key } },
    }
    const outcome = { type: 'interrupt', interrupts: [interrupt] }
    const ended = recovered.frames.at(-1)
    expect(ended?.type === 'RUN_FINISHED' && ended.outcome).toEqual(outcome)
    expect(recovered.client.events.at(-1)).toMatchObject({ outcome })

    // A resume whose requests were never recorded: recorded again, and nothing runs.
    const lugosRunId = unknown[0]?.state.runId ?? ''
    const savesBefore = [first.saves.length, second.saves.length]
    const unrecorded = await runRecorded(
      aguiHandler({
        agent,
        start,
        interrupts,
        resume: () => ({ unrecorded: unknown, runId: lugosRunId }),
      }),
      { threadId: 't1', runId: 'r3' },
      { resume: [{ interruptId: interrupt.id ?? '', status: 'resolved', payload: {} }] },
    )
    expect(seen).toHaveLength(2)
    expect(seen[1]?.events).toEqual(unknown)
    expect(seen[1]?.ctx.request).toBe(unrecorded.requests[0])
    expect(seen[1]?.ctx.body).toMatchObject({ threadId: 't1', runId: 'r3' })
    expect(unrecorded.frames[0]).toMatchObject({
      type: 'RUN_STARTED',
      runId: 'r3',
      metadata: { lugos: { runId: lugosRunId } },
    })
    const last = unrecorded.frames.at(-1)
    expect(last).toMatchObject({ metadata: { lugos: { stopReason: 'interrupted' } } })
    expect(last?.type === 'RUN_FINISHED' && last.outcome).toEqual(outcome)
    expect(unrecorded.client.events.at(-1)).toMatchObject({ outcome })
    expect(model.requests).toHaveLength(2)
    expect(executed).toHaveLength(1)
    expect([first.saves.length, second.saves.length]).toEqual(savesBefore)
  })
})

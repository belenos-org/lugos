// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The full AG-UI handler (ADR 0006, section 4): FR-AG4, FR-AG6 and FR-AG10, through the package's
// entry point and the shared client helper for every stream; FR-AG5, FR-AG7, FR-AG8 and FR-AG9
// moved to the usage tests (M10, T4). Interrupts expire in 2200, since the client compares with real time.
import type { AgentEvent, ModelPort, Tool } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { type AguiActivity, aguiHandler, type InterruptEvent } from '../../src/index.ts'
import {
  type Frame,
  frameReader,
  framesOf,
  type Log,
  latch,
  parseFrames,
  readInto,
  runBody,
  runClient,
  runRequest,
  settle,
  typesOf,
} from '../support/client.ts'
import { agentOver, collect, reply, scripted, tool } from '../support/runs.ts'

const IDS = { threadId: 't1', runId: 'r1' }
const INSTRUCTIONS = 'SENTINEL-instructions-0b7d'
const start = () => ({ input: 'Question' })

const publish = (execute: Tool['execute'] = () => ({ published: true })): Tool => ({
  ...tool('publish'),
  effect: 'write',
  needsApproval: true,
  execute,
})

/** A run interrupted by a tool needing approval and by a `beforeTool` interrupt on a read tool. */
const toolInterrupts = () =>
  scripted(
    [
      reply(
        ['Publishing.'],
        [
          { callId: 'call-publish', name: 'publish' },
          { callId: 'call-lookup', name: 'lookup' },
        ],
      ),
    ],
    {
      instructions: INSTRUCTIONS,
      tools: [publish(), tool('lookup')],
      middleware: [
        {
          beforeTool: (_ctx, call) =>
            call.name === 'lookup'
              ? { kind: 'interrupt', reason: 'Check the lookup.' }
              : { kind: 'proceed' },
        },
      ],
    },
  ).agent

/** A run interrupted by `beforeModel`. */
const modelInterrupt = () =>
  scripted([], {
    instructions: INSTRUCTIONS,
    middleware: [{ beforeModel: () => ({ kind: 'interrupt', reason: 'Check first.' }) }],
  }).agent

const expiryOf = (index: number) => `2200-01-0${index + 2}T00:00:00.000Z`
const recordedFor = (events: readonly InterruptEvent[]) =>
  Object.fromEntries(
    events.map((event, index) => [event.request.requestId, { expiresAt: expiryOf(index) }]),
  )

/** One activity per interrupt event, nothing for the others. */
const approvalActivity = (event: AgentEvent): AguiActivity | undefined =>
  event.type === 'interrupt'
    ? {
        messageId: `approval-${event.request.requestId}`,
        activityType: 'lugos-approval',
        content: { requestId: event.request.requestId },
        replace: true,
      }
    : undefined

const lastOf = (frames: readonly Frame[]) => frames.at(-1) ?? { type: 'NONE' }

describe('FR-AG4', () => {
  it('FR-AG4: given a run interrupted by an approval on a write tool and a beforeTool interrupt on a read tool with a sentinel in its instructions, a run interrupted by beforeModel, a delayed interrupts hook and an activity per interrupt, when they are served, then each run finishes with one interrupt per request with its id, reason, message, expiry, tool call and effect, no frame is written while the hook runs, the activities follow it before RUN_FINISHED, the sentinel is in no frame and the client completes both streams', async () => {
    for (const [agent, expected] of [
      [toolInterrupts, 'tool'],
      [modelInterrupt, 'model'],
    ] as const) {
      const log: Log = []
      const seen: InterruptEvent[] = []
      const called = latch()
      const gate = latch()
      const handler = aguiHandler({
        agent: agent(),
        start,
        activities: approvalActivity,
        interrupts: async (events) => {
          log.push('called')
          called.open()
          await gate.opened
          seen.push(...events)
          log.push('resolved')
          return recordedFor(events)
        },
      })
      const reading = readInto(frameReader(await handler(runRequest(runBody('t1', 'r1')))), log)
      await Promise.race([called.opened, reading])
      await settle()
      gate.open()
      await reading

      const requests = seen.map((event) => event.request)
      // The core asks `beforeTool` before `needsApproval`, so the lookup's request comes first.
      const interrupts =
        expected === 'tool'
          ? [
              {
                id: requests[0]?.requestId,
                reason: 'tool_approval',
                message: 'Check the lookup.',
                toolCallId: 'call-lookup',
                expiresAt: expiryOf(0),
                metadata: { lugos: { effect: 'read' } },
              },
              {
                id: requests[1]?.requestId,
                reason: 'tool_approval',
                message: requests[1]?.reason,
                toolCallId: 'call-publish',
                expiresAt: expiryOf(1),
                metadata: { lugos: { effect: 'write' } },
              },
            ]
          : [
              {
                id: requests[0]?.requestId,
                reason: 'approval',
                message: 'Check first.',
                expiresAt: expiryOf(0),
              },
            ]
      expect(requests).toHaveLength(interrupts.length)
      const last = lastOf(framesOf(log))
      expect(last).toMatchObject({
        type: 'RUN_FINISHED',
        threadId: 't1',
        runId: 'r1',
        metadata: { lugos: { stopReason: 'interrupted' } },
      })
      expect(last.type === 'RUN_FINISHED' && last.outcome).toEqual({
        type: 'interrupt',
        interrupts,
      })
      const calledAt = log.indexOf('called')
      expect(log.indexOf('resolved')).toBe(calledAt + 1)
      const before = typesOf(framesOf(log.slice(0, calledAt)))
      expect(before).not.toContain('ACTIVITY_SNAPSHOT')
      expect(before).not.toContain('RUN_FINISHED')
      const after = framesOf(log.slice(calledAt + 2))
      expect(after.filter((frame) => frame.type === 'ACTIVITY_SNAPSHOT')).toEqual(
        requests.map(({ requestId }) => ({
          type: 'ACTIVITY_SNAPSHOT',
          messageId: `approval-${requestId}`,
          activityType: 'lugos-approval',
          content: { requestId },
          replace: true,
        })),
      )
      expect(after.at(-1)).toBe(last)
      expect(JSON.stringify(log)).not.toContain(INSTRUCTIONS)

      const client = await runClient(
        aguiHandler({
          agent: agent(),
          start,
          activities: approvalActivity,
          interrupts: async (events) => recordedFor(events),
        }),
        IDS,
      )
      expect(client.events.at(-1)).toMatchObject({ outcome: { type: 'interrupt', interrupts } })
    }
  })
})

describe('FR-AG6', () => {
  it('FR-AG6: given an activities function that returns an activity for one tool result and nothing for other events, when the run is served, then exactly one ACTIVITY_SNAPSHOT with its fields follows that tool result and the client completes', async () => {
    const surface: AguiActivity = {
      messageId: 'a2ui-surface-call-1',
      activityType: 'a2ui-surface',
      content: { a2ui_operations: [{ version: '1.0' }] },
      replace: true,
    }
    const serve = () =>
      aguiHandler({
        agent: scripted(
          [
            reply(
              [],
              [
                { callId: 'call-1', name: 'render' },
                { callId: 'call-2', name: 'lookup' },
              ],
            ),
            reply(['Done.']),
          ],
          { tools: [tool('render'), tool('lookup')] },
        ).agent,
        start,
        activities: (event) =>
          event.type === 'tool.result' && event.result.callId === 'call-1' ? surface : undefined,
      })
    const frames = parseFrames(await (await serve()(runRequest(runBody('t1', 'r1')))).text())
    const activities = frames.filter((frame) => frame.type === 'ACTIVITY_SNAPSHOT')
    expect(activities).toEqual([{ type: 'ACTIVITY_SNAPSHOT', ...surface }])
    const resultAt = frames.findIndex(
      (frame) => frame.type === 'TOOL_CALL_RESULT' && frame.toolCallId === 'call-1',
    )
    expect(frames[resultAt + 1]).toEqual(activities[0])
    const client = await runClient(serve(), IDS)
    expect(client.events.at(-1)?.type).toBe('RUN_FINISHED')
    expect(typesOf(client.events)).toContain('ACTIVITY_SNAPSHOT')
  })
})

/** A model that streams one delta, then waits for its signal and rejects with its reason. */
function untilAborted() {
  const signals: AbortSignal[] = []
  const port: ModelPort = {
    id: 'fake:model',
    async *stream(request) {
      signals.push(request.signal)
      yield { type: 'text-delta', delta: 'Streaming' }
      await new Promise((resolve) => {
        if (request.signal.aborted) resolve(undefined)
        request.signal.addEventListener('abort', resolve)
      })
      throw request.signal.reason
    },
  }
  return { port, signals }
}

/** The state and request of a run interrupted for approval on `publish`. */
async function interruptedPublish() {
  const events = await collect(
    scripted([reply([], [{ callId: 'call-publish', name: 'publish' }])], {
      tools: [publish()],
    }).agent.run('Publish'),
  )
  const interrupt = events.flatMap((event) => (event.type === 'interrupt' ? [event] : []))[0]
  if (interrupt === undefined) throw new Error('the run was not interrupted')
  const runId = events.flatMap((event) => (event.type === 'run.started' ? [event.runId] : []))[0]
  return { ...interrupt, runId: runId ?? '' }
}

const resumeBody = (requestId: string, runId: string) => ({
  ...runBody('t1', runId),
  resume: [
    { interruptId: requestId, status: 'resolved' as const, payload: { answer: 'approved' } },
  ],
})

const isContent = (frame: Frame) => frame.type === 'TEXT_MESSAGE_CONTENT'

describe('FR-AG10', () => {
  it("FR-AG10: given stub resume hooks returning a stored run with a per-run model and context or pending requests, and an interrupts hook waiting on a latch, when new runs are aborted by their request or by cancelling their body, a resumed run is aborted both ways, and an interrupting run is aborted while the hook waits, then the resumed run uses the per-run model and context and reaches its end unaborted, the pending result streams its interrupts without a model call, the new runs' model calls are aborted with no later call, and the hook runs to completion", async () => {
    // New runs: aborted by the request's signal, then by cancelling the body.
    for (const how of ['request', 'body'] as const) {
      const model = untilAborted()
      const ran: string[] = []
      const handler = aguiHandler({
        agent: agentOver(model.port, {
          tools: [{ ...tool('lookup'), execute: () => ran.push('lookup') }],
        }),
        start,
      })
      const request = new AbortController()
      const frames = frameReader(await handler(runRequest(runBody('t1', 'r1'), request.signal)))
      const log: Log = []
      await readInto(frames, log, isContent)
      if (how === 'request') {
        request.abort()
        await readInto(frames, log)
        expect(lastOf(framesOf(log))).toMatchObject({
          type: 'RUN_FINISHED',
          outcome: { type: 'cancelled' },
          metadata: { lugos: { stopReason: 'aborted' } },
        })
      } else {
        await frames.cancel()
        await settle()
      }
      expect(model.signals.map((signal) => signal.aborted)).toEqual([true])
      expect(ran).toEqual([])
    }

    // A resumed run: detached from its request and from its body.
    const { request, state, runId } = await interruptedPublish()
    const resumeWith = (perRun: ModelPort, ran: unknown[], onTool: () => Promise<void>) =>
      aguiHandler({
        agent: agentOver(fakeModel([]), {
          tools: [
            publish(async (_input, ctx) => {
              ran.push(ctx.context)
              await onTool()
              return { published: true }
            }),
          ],
        }),
        start,
        resume: () => ({
          resume: state,
          approvals: { [request.requestId]: { answer: 'approved' } },
          context: { marker: 'CONTEXT-MARKER' },
          model: perRun,
        }),
        activities: (event) => {
          if (event.type === 'run.finished') ended.open(event.stopReason)
          return undefined
        },
      })
    let ended = latch<string>()
    const perRun = fakeModel([reply(['Published.'])])
    const toolStarted = latch()
    const gate = latch()
    const ran: unknown[] = []
    const aborter = new AbortController()
    const handler = resumeWith(perRun, ran, async () => {
      toolStarted.open()
      await gate.opened
    })
    const frames = frameReader(
      await handler(runRequest(resumeBody(request.requestId, 'r2'), aborter.signal)),
    )
    expect(await frames.next()).toMatchObject({
      type: 'RUN_STARTED',
      runId: 'r2',
      metadata: { lugos: { runId } },
    })
    await toolStarted.opened
    aborter.abort()
    await frames.cancel()
    gate.open()
    expect(await ended.opened).toBe('end')
    expect(ran).toEqual([{ marker: 'CONTEXT-MARKER' }])
    expect(perRun.requests.map((sent) => sent.signal.aborted)).toEqual([false])

    // The same resume through the client, whose request is aborted while the tool runs.
    ended = latch<string>()
    const clientAbort = new AbortController()
    const viaClient = fakeModel([reply(['Published.'])])
    const read = await runClient(
      resumeWith(viaClient, [], async () => clientAbort.abort()),
      { threadId: 't1', runId: 'r3' },
      { signal: clientAbort.signal, resume: resumeBody(request.requestId, 'r3').resume },
    )
    expect(read.events.at(-1)).toMatchObject({ outcome: { type: 'success' } })
    expect(viaClient.requests).toHaveLength(1)

    // Requests still pending: streamed as an interrupt outcome, and nothing runs.
    const idle = scripted([])
    const pending = () =>
      aguiHandler({
        agent: idle.agent,
        start,
        resume: () => ({
          pending: [{ request, expiresAt: '2200-01-02T00:00:00.000Z' }],
          runId,
        }),
      })
    const pendingFrames = parseFrames(
      await (await pending()(runRequest(resumeBody(request.requestId, 'r4')))).text(),
    )
    const interrupts = [
      {
        id: request.requestId,
        reason: 'tool_approval',
        message: request.reason,
        toolCallId: 'call-publish',
        expiresAt: '2200-01-02T00:00:00.000Z',
        metadata: { lugos: { effect: 'write' } },
      },
    ]
    expect(pendingFrames).toMatchObject([
      { type: 'RUN_STARTED', threadId: 't1', runId: 'r4', metadata: { lugos: { runId } } },
      {
        type: 'RUN_FINISHED',
        outcome: { type: 'interrupt', interrupts },
        metadata: { lugos: { stopReason: 'interrupted' } },
      },
    ])
    expect(pendingFrames).toHaveLength(2)
    const pendingRead = await runClient(
      pending(),
      { threadId: 't1', runId: 'r5' },
      { resume: resumeBody(request.requestId, 'r5').resume },
    )
    expect(pendingRead.events.at(-1)).toMatchObject({ outcome: { type: 'interrupt', interrupts } })
    expect(idle.model.requests).toEqual([])

    // A new run that interrupts, aborted while its interrupts hook waits.
    const hook: string[] = []
    const called = latch()
    const recorded = latch()
    const interrupting = aguiHandler({
      agent: scripted([reply([], [{ callId: 'call-publish', name: 'publish' }])], {
        tools: [publish()],
      }).agent,
      start,
      interrupts: async (events) => {
        hook.push('called')
        called.open()
        await recorded.opened
        hook.push('completed')
        return recordedFor(events)
      },
    })
    const abortWhileRecording = new AbortController()
    const response = await interrupting(runRequest(runBody('t1', 'r6'), abortWhileRecording.signal))
    const log: Log = []
    const reading = readInto(frameReader(response), log)
    await Promise.race([called.opened, reading])
    abortWhileRecording.abort()
    await settle()
    recorded.open()
    await reading
    expect(hook).toEqual(['called', 'completed'])
    expect(lastOf(framesOf(log))).toMatchObject({
      outcome: { type: 'interrupt', interrupts: [{ expiresAt: expiryOf(0) }] },
    })
  })
})

// SPDX-License-Identifier: CECILL-C
// The handler's refusals before a run, its cancellation, an unrecorded interrupt, and the shared
// client helper's own guarantee: a stream the official client rejects fails the test.
import type { ModelPort } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { type AguiHandlerOptions, aguiHandler } from '../../src/index.ts'
import { parseFrames, runBody, runClient, runRequest } from '../support/client.ts'
import { agentOver, reply, scripted, tool } from '../support/runs.ts'

const IDS = { threadId: 't1', runId: 'r1' }

/** A handler whose `start` is counted, over a model that must never be called. */
function guarded(start: AguiHandlerOptions['start'] = () => ({ input: 'Hi' })) {
  const calls = { start: 0 }
  const { model, agent } = scripted([])
  const handler = aguiHandler({
    agent,
    start: (ctx) => {
      calls.start += 1
      return start(ctx)
    },
  })
  return { handler, calls, model }
}

describe('aguiHandler before the run', () => {
  it('refuses a body that is not JSON or not a RunAgentInput with 400, before start', async () => {
    const { handler, calls, model } = guarded()
    const { runId: _runId, ...noRunId } = runBody('t1', 'r1')
    const bodies = [
      'not json',
      noRunId,
      { ...runBody('t1', 'r1'), threadId: '' },
      { ...runBody('t1', 'r1'), messages: [{ content: 'no role' }] },
      { ...runBody('t1', 'r1'), messages: 'none' },
      { ...runBody('t1', 'r1'), resume: [{ status: 'resolved' }] },
      { ...runBody('t1', 'r1'), resume: [{ interruptId: 'q1', status: 'done' }] },
      [runBody('t1', 'r1')],
    ]
    for (const body of bodies) {
      const response = await handler(runRequest(body))
      expect(response.status).toBe(400)
      expect(response.headers.get('content-type')).not.toBe('text/event-stream')
    }
    expect(calls.start).toBe(0)
    expect(model.requests).toHaveLength(0)
  })

  it('refuses resume entries, which this handler does not serve yet, with 400', async () => {
    const { handler, calls } = guarded()
    const body = { ...runBody('t1', 'r1'), resume: [{ interruptId: 'q1', status: 'cancelled' }] }
    expect((await handler(runRequest(body))).status).toBe(400)
    expect(calls.start).toBe(0)
  })

  it("sends start's Response as is, 400 without an input, and a generic 500 when start throws", async () => {
    const tooMany = new Response(null, { status: 429 })
    expect(await guarded(() => tooMany).handler(runRequest(runBody('t1', 'r1')))).toBe(tooMany)
    const noInput = guarded(() => ({}))
    expect((await noInput.handler(runRequest(runBody('t1', 'r1')))).status).toBe(400)
    const throwing = guarded(() => {
      throw new Error('SENTINEL-start-secret')
    })
    const failed = await throwing.handler(runRequest(runBody('t1', 'r1')))
    expect(failed.status).toBe(500)
    expect(await failed.text()).not.toContain('SENTINEL')
    expect(throwing.model.requests).toHaveLength(0)
  })

  it('accepts a body with an empty resume list as a new run, keeping unknown keys for start', async () => {
    const seen: unknown[] = []
    const { agent } = scripted([reply(['Hi.'])])
    const handler = aguiHandler({
      agent,
      start: ({ body }) => {
        seen.push(body.forwardedProps, body.extra)
        return { input: 'Hi', context: { marker: 1 }, model: scripted([reply(['Hi.'])]).model }
      },
    })
    const response = await handler(runRequest({ ...runBody('t1', 'r1'), resume: [], extra: 7 }))
    expect(parseFrames(await response.text()).at(-1)?.type).toBe('RUN_FINISHED')
    expect(seen).toEqual([{}, 7])
  })
})

describe('aguiHandler during the run', () => {
  it('ends an interrupted run with RUN_ERROR interrupt_not_recorded until interrupts are recorded', async () => {
    const publish = { ...tool('publish'), needsApproval: true }
    const handler = () =>
      aguiHandler({
        agent: scripted([reply([], [{ callId: 'call-1', name: 'publish' }])], { tools: [publish] })
          .agent,
        start: () => ({ input: 'Publish' }),
      })
    const response = await handler()(runRequest(runBody('t1', 'r1')))
    expect(parseFrames(await response.text()).at(-1)).toMatchObject({
      type: 'RUN_ERROR',
      code: 'interrupt_not_recorded',
      message: 'The run failed (interrupt_not_recorded).',
    })
    const client = await runClient(handler(), IDS)
    expect(client.events.at(-1)?.type).toBe('RUN_ERROR')
  })

  it("aborts the run's model call when the reader cancels the body", async () => {
    const signals: AbortSignal[] = []
    const waiting: ModelPort = {
      id: 'fake:model',
      async *stream(request) {
        signals.push(request.signal)
        yield { type: 'text-delta', delta: 'Streaming' }
        await new Promise((resolve) => request.signal.addEventListener('abort', resolve))
        throw request.signal.reason
      },
    }
    const handler = aguiHandler({ agent: agentOver(waiting), start: () => ({ input: 'Go' }) })
    const response = await handler(runRequest(runBody('t1', 'r1')))
    const reader = response.body?.getReader()
    const decoder = new TextDecoder()
    let text = ''
    while (!text.includes('TEXT_MESSAGE_CONTENT')) {
      const chunk = await reader?.read()
      text += decoder.decode(chunk?.value)
    }
    expect(signals.map((signal) => signal.aborted)).toEqual([false])
    await reader?.cancel()
    expect(signals.map((signal) => signal.aborted)).toEqual([true])
  })
})

describe('the shared client helper', () => {
  it('fails when the official client rejects the stream', async () => {
    const unclosed = [
      { type: 'RUN_STARTED', threadId: 't1', runId: 'r1' },
      { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' },
      { type: 'RUN_FINISHED', threadId: 't1', runId: 'r1' },
    ]
    const broken = async () =>
      new Response(unclosed.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
        headers: { 'content-type': 'text/event-stream' },
      })
    await expect(runClient(broken, IDS)).rejects.toThrow()
  })
})

// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Body checks beyond FR-AG7, and the shared client helper's own guarantee: a stream the official
// client rejects fails the test.
import { describe, expect, it } from 'vitest'
import { type AguiHandlerOptions, aguiHandler } from '../../src/index.ts'
import { parseFrames, runBody, runClient, runRequest } from '../support/client.ts'
import { reply, scripted } from '../support/runs.ts'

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

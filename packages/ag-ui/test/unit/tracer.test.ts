// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The tracer bullet: a text-only run mapped by the pure fold, framed as SSE by the handler and
// read in process by the official AG-UI client.
import { describe, expect, it } from 'vitest'
import { aguiEvents, aguiHandler } from '../../src/index.ts'
import { parseFrames, runBody, runClient, runRequest, typesOf } from '../support/client.ts'
import { collect, reply, scripted } from '../support/runs.ts'

const textRun = () => scripted([reply(['Hello, ', 'reader.'])]).agent

describe('a text-only run', () => {
  it('maps to a started run, one step, one assistant message, its usage and a success', async () => {
    const events = await collect(textRun().run('Hi'))
    expect(typesOf(aguiEvents(events, { threadId: 't1', runId: 'r1' }))).toEqual([
      'RUN_STARTED',
      'STEP_STARTED',
      'TEXT_MESSAGE_START',
      'TEXT_MESSAGE_CONTENT',
      'TEXT_MESSAGE_CONTENT',
      'TEXT_MESSAGE_END',
      'CUSTOM',
      'STEP_FINISHED',
      'RUN_FINISHED',
    ])
  })

  it('is served as SSE frames that the official client reads to the end', async () => {
    const serve = () => aguiHandler({ agent: textRun(), start: () => ({ input: 'Hi' }) })
    const response = await serve()(runRequest(runBody('t1', 'r1')))
    expect(response.status).toBe(200)
    const frames = parseFrames(await response.text())
    expect(frames).toEqual(
      aguiEvents(await collect(textRun().run('Hi')), { threadId: 't1', runId: 'r1' }),
    )

    const client = await runClient(serve(), { threadId: 't1', runId: 'r1' })
    expect(client.events.at(-1)?.type).toBe('RUN_FINISHED')
    expect(client.messages.at(-1)).toMatchObject({ role: 'assistant', content: 'Hello, reader.' })
  })
})

// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: know what happens when the client leaves. A new run stops when the request's signal
// aborts or the reader cancels the response body: its model call is aborted and the run ends
// `aborted`. A resumed run is detached: an approved `write` tool must not be left half done, so
// it runs to its end and the handler drops the frames nobody reads. The guide states the rule
// (docs/guides/ag-ui.md, "The steps", 6).
import { aguiHandler, type InterruptEvent } from '@lugos/ag-ui'
import { defineAgent, type ModelPort, type Tool } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

/** A model that streams one delta, then waits until its model call is aborted. */
function slowModel() {
  const signals: AbortSignal[] = []
  const model: ModelPort = {
    id: 'slow:model',
    async *stream(request) {
      signals.push(request.signal)
      yield { type: 'text-delta', delta: 'Thinking' }
      await new Promise((resolve) => {
        if (request.signal.aborted) resolve(undefined)
        request.signal.addEventListener('abort', resolve)
      })
      throw request.signal.reason
    },
  }
  return { model, signals }
}

const posted = (body: object, signal?: AbortSignal) =>
  new Request('http://localhost/agents/editor/runs', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ threadId: 'thread-1', runId: 'run-1', messages: [], ...body }),
    ...(signal === undefined ? {} : { signal }),
  })

/** Reads the body until a frame contains `marker`; returns the text read and the reader. */
async function readUntil(response: Response, marker: string) {
  const reader = response.body?.getReader()
  if (reader === undefined) throw new Error('no body')
  const decoder = new TextDecoder()
  let text = ''
  while (!text.includes(marker)) {
    const chunk = await reader.read()
    if (chunk.done) break
    text += decoder.decode(chunk.value, { stream: true })
  }
  return { reader, text, decoder }
}

describe('stopping a run when the client leaves', () => {
  it('given a new run and a resumed run, when the client aborts the request or cancels the response body, then the new run stops: its model call is aborted and the stream ends with RUN_FINISHED cancelled, stopReason aborted; and the approved resume still finishes: its tool completes, its next model call is not aborted, and it ends with end', async () => {
    // A new run, aborted by its request's signal.
    const aborted = slowModel()
    const handleNew = aguiHandler({
      agent: defineAgent({ name: 'editor', model: aborted.model, budget: { maxSteps: 2 } }),
      start: () => ({ input: 'Write a long essay.' }),
    })
    const leaving = new AbortController()
    const read = await readUntil(
      await handleNew(posted({}, leaving.signal)),
      'TEXT_MESSAGE_CONTENT',
    )
    leaving.abort()
    let rest = read.text
    for (let chunk = await read.reader.read(); !chunk.done; chunk = await read.reader.read()) {
      rest += read.decoder.decode(chunk.value, { stream: true })
    }

    expect(aborted.signals.map((signal) => signal.aborted)).toEqual([true])
    const last = JSON.parse(rest.trim().split('\n\n').at(-1)?.slice('data: '.length) ?? '{}')
    expect(last).toMatchObject({
      type: 'RUN_FINISHED',
      outcome: { type: 'cancelled' },
      metadata: { lugos: { stopReason: 'aborted' } },
    })

    // A new run whose reader cancels the response body.
    const cancelled = slowModel()
    const handleCancelled = aguiHandler({
      agent: defineAgent({ name: 'editor', model: cancelled.model, budget: { maxSteps: 2 } }),
      start: () => ({ input: 'Write a long essay.' }),
    })
    const { reader } = await readUntil(await handleCancelled(posted({})), 'TEXT_MESSAGE_CONTENT')
    await reader.cancel()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(cancelled.signals.map((signal) => signal.aborted)).toEqual([true])

    // A resumed run: once an approved write tool runs, the client cannot stop it.
    const executed: string[] = []
    let toolStarted = () => {}
    const started = new Promise<void>((resolve) => {
      toolStarted = resolve
    })
    let finishTool = () => {}
    const finished = new Promise<void>((resolve) => {
      finishTool = resolve
    })
    const publish: Tool = {
      name: 'publish',
      description: 'Publishes the draft.',
      inputSchema: { type: 'object' },
      effect: 'write',
      needsApproval: true,
      execute: async () => {
        toolStarted()
        await finished
        executed.push('published')
        return { published: true }
      },
    }
    const model = fakeModel([
      [
        { type: 'tool-call', callId: 'call-1', name: 'publish', input: '{}' },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
      [
        { type: 'text-delta', delta: 'Published.' },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
    ])
    const paused: InterruptEvent[] = []
    let ended = (_stopReason: string) => {}
    const end = new Promise<string>((resolve) => {
      ended = resolve
    })
    const handle = aguiHandler({
      agent: defineAgent({ name: 'editor', model, tools: [publish], budget: { maxSteps: 4 } }),
      start: () => ({ input: 'Publish my draft.' }),
      interrupts: (events) => {
        paused.push(...events)
        return {}
      },
      resume: () => {
        const [event] = paused
        if (event === undefined) return new Response(null, { status: 404 })
        return {
          resume: event.state,
          approvals: { [event.request.requestId]: { answer: 'approved' } },
        }
      },
      // Activities see every event, so this one tells the test how the resumed run ended.
      activities: (event) => {
        if (event.type === 'run.finished' && event.stopReason !== 'interrupted') {
          ended(event.stopReason)
        }
        return undefined
      },
    })
    await (await handle(posted({}))).text()
    const client = new AbortController()

    const response = await handle(
      posted(
        {
          runId: 'run-2',
          resume: [{ interruptId: paused[0]?.request.requestId, status: 'resolved' }],
        },
        client.signal,
      ),
    )
    await started
    client.abort()
    await response.body?.cancel()
    finishTool()

    expect(await end).toBe('end')
    expect(executed).toEqual(['published'])
    expect(model.requests.map((request) => request.signal.aborted)).toEqual([false, false])
  })
})

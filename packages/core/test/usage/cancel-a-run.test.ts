// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: cancel a run when the user leaves: abort its signal, or stop reading its events.
// Guide: docs/guides/core.md, "The steps" (7, cancellation) and "Failure cases" (aborted).

import {
  type AgentEvent,
  defineAgent,
  LugosError,
  type ModelPort,
  type ModelRequest,
  type RunHandle,
  type Tool,
} from '@lugos/core'
import { describe, expect, it } from 'vitest'

/** Resolves when `signal` aborts; a model or a tool that honours its signal waits on this. */
const abortedBy = (signal: AbortSignal) =>
  new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))

/** A promise the test settles by hand, to order a run's steps without timers. */
function gate() {
  let open = () => {}
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  return { opened, open }
}

describe('cancel a run', () => {
  it('given a model stream in flight, when the caller aborts the signal, then the model sees the abort and the run ends with aborted at once; the model call is still charged', async () => {
    const requests: ModelRequest[] = []
    const model: ModelPort = {
      id: 'test:slow',
      async *stream(request) {
        requests.push(request)
        yield { type: 'text-delta', delta: 'Let me think' }
        await new Promise(() => {}) // this port ignores its signal and never ends
      },
    }
    const agent = defineAgent({ name: 'slow', model, budget: { maxSteps: 1 } })
    const leave = new AbortController()

    const run = agent.run('Hi', { signal: leave.signal })
    const events: AgentEvent[] = []
    for await (const event of run) {
      events.push(event)
      if (event.type === 'text.delta') leave.abort()
    }

    expect(requests[0]?.signal.aborted).toBe(true)
    expect(events.slice(-2)).toMatchObject([
      { type: 'usage', usage: { estimated: true } },
      { type: 'run.finished', stopReason: 'aborted' },
    ])
    expect((await run.result).stopReason).toBe('aborted')
  })

  it('given a tool that ignores its signal, when the caller aborts during the tool call, then the run ends with aborted without waiting for the tool', async () => {
    const started = gate()
    let toolSignal: AbortSignal | undefined
    const stubborn: Tool = {
      name: 'report',
      description: 'Build a long report.',
      inputSchema: { type: 'object' },
      effect: 'read',
      async execute(_input, ctx) {
        toolSignal = ctx.signal
        started.open()
        await new Promise(() => {})
      },
    }
    const model: ModelPort = {
      id: 'test:scripted',
      async *stream() {
        yield { type: 'tool-call', callId: 'c1', name: 'report', input: '{}' }
        yield {
          type: 'finish',
          finishReason: { unified: 'tool-calls' },
          usage: { inputTokens: 5, outputTokens: 5 },
        }
      },
    }
    const agent = defineAgent({
      name: 'reporter',
      model,
      tools: [stubborn],
      budget: { maxSteps: 2 },
    })
    const leave = new AbortController()

    const result = agent.run('Report.', { signal: leave.signal }).result
    await started.opened
    leave.abort()

    expect((await result).stopReason).toBe('aborted')
    expect(toolSignal?.aborted).toBe(true)
  })

  it('given a consumer that breaks out of the events before reading result, when it breaks during a model stream, then the run is aborted: the model sees its signal and result ends with aborted', async () => {
    const more = gate()
    let modelSignal: AbortSignal | undefined
    const model: ModelPort = {
      id: 'test:scripted',
      async *stream(request) {
        modelSignal = request.signal
        yield { type: 'text-delta', delta: 'Hel' }
        await Promise.race([more.opened, abortedBy(request.signal)])
        yield { type: 'text-delta', delta: 'lo' }
        yield {
          type: 'finish',
          finishReason: { unified: 'stop' },
          usage: { inputTokens: 3, outputTokens: 2 },
        }
      },
    }
    const agent = defineAgent({ name: 'chat', model, budget: { maxSteps: 1 } })

    const run = agent.run('Hi')
    for await (const event of run) if (event.type === 'text.delta') break
    more.open()

    expect((await run.result).stopReason).toBe('aborted')
    expect(modelSignal?.aborted).toBe(true)
  })

  it('given a consumer that breaks out at the terminal event, when it breaks, then nothing is aborted and result holds the answer', async () => {
    const model: ModelPort = {
      id: 'test:scripted',
      async *stream() {
        yield { type: 'text-delta', delta: 'Hello.' }
        yield {
          type: 'finish',
          finishReason: { unified: 'stop' },
          usage: { inputTokens: 3, outputTokens: 2 },
        }
      },
    }
    const run = defineAgent({ name: 'chat', model, budget: { maxSteps: 1 } }).run('Hi')

    for await (const event of run) if (event.type === 'run.finished') break

    expect(await run.result).toEqual({
      stopReason: 'end',
      output: 'Hello.',
      usage: { inputTokens: 3, outputTokens: 2 },
    })
  })

  it('given a run handle, when it is iterated twice, or iterated after result drained it, then the second consumer gets LugosError run_consumed: a run has one consumer', async () => {
    const model: ModelPort = {
      id: 'test:scripted',
      async *stream() {
        yield { type: 'text-delta', delta: 'Hello.' }
        yield {
          type: 'finish',
          finishReason: { unified: 'stop' },
          usage: { inputTokens: 3, outputTokens: 2 },
        }
      },
    }
    const agent = defineAgent({ name: 'chat', model, budget: { maxSteps: 1 } })
    const consumedTwice = (run: RunHandle<string>) => {
      try {
        run[Symbol.asyncIterator]()
        return undefined
      } catch (error) {
        return error
      }
    }

    const iterated = agent.run('Hi')
    iterated[Symbol.asyncIterator]()
    const second = consumedTwice(iterated)
    expect(second).toBeInstanceOf(LugosError)
    expect(second).toMatchObject({ code: 'run_consumed' })

    const drained = agent.run('Hi')
    expect((await drained.result).output).toBe('Hello.')
    expect(consumedTwice(drained)).toMatchObject({ code: 'run_consumed' })
  })
})

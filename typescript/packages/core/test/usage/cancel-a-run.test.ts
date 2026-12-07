// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: cancel a run when the user leaves: abort its signal, or stop reading its events.
// Guide: docs/guides/core.md, "The steps" (7, cancellation) and "Failure cases" (aborted).

import {
  type AgentEvent,
  defineAgent,
  LugosError,
  type Middleware,
  type ModelPort,
  type ModelRequest,
  type RunHandle,
  type Tool,
} from '@lugos/core'
import { describe, expect, it } from 'vitest'

/** A promise the test settles by hand, to order a run's steps without timers. */
function gate() {
  let open = () => {}
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  return { opened, open }
}

describe('cancel a run', () => {
  it('given a model stream in flight, when the caller aborts the signal, then the model sees the abort and the run ends with aborted at once, without waiting for a port that ignores its signal; the model call is still charged, and a port that honours its signal stops its own work', async () => {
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

    // The run does not wait for a port that ignores its signal, but it cannot stop the port's own
    // work: a pending timer or socket in that port lives on, and can keep the process from
    // exiting. A port honours request.signal instead, as a fetch does: it stops its work on abort.
    let pending = false
    const honouring: ModelPort = {
      id: 'test:honouring',
      async *stream(request) {
        const answer = new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 60_000) // a slow answer, on its way
          pending = true
          request.signal.addEventListener('abort', () => {
            clearTimeout(timer)
            pending = false
            resolve()
          })
        })
        yield { type: 'text-delta', delta: 'Let me think' }
        await answer
      },
    }
    const polite = new AbortController()
    const second = defineAgent({ name: 'slow', model: honouring, budget: { maxSteps: 1 } }).run(
      'Hi',
      { signal: polite.signal },
    )
    for await (const event of second) {
      if (event.type === 'text.delta') {
        expect(pending).toBe(true)
        polite.abort()
      }
    }
    expect((await second.result).stopReason).toBe('aborted')
    expect(pending).toBe(false) // the port's timer is cleared: nothing is left running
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

  it('given a consumer that breaks out of the events before reading result, when it breaks during a long model stream, then the run is aborted: the model sees its signal, its stream is closed, and result ends with aborted', async () => {
    let modelSignal: AbortSignal | undefined
    let closed = false
    const model: ModelPort = {
      id: 'test:long',
      async *stream(request) {
        modelSignal = request.signal
        try {
          for (let at = 0; at < 1000; at++) yield { type: 'text-delta', delta: 'more ' }
          yield { type: 'finish', finishReason: { unified: 'stop' } }
        } finally {
          closed = true // a real adapter releases its HTTP connection here
        }
      },
    }
    const agent = defineAgent({ name: 'chat', model, budget: { maxSteps: 1 } })

    const run = agent.run('Hi')
    for await (const event of run) if (event.type === 'text.delta') break

    expect(closed).toBe(true)
    expect(modelSignal?.aborted).toBe(true)
    expect((await run.result).stopReason).toBe('aborted')
  })

  it('given a consumer that breaks out at the terminal event, when it breaks, then nothing is aborted and result holds the answer', async () => {
    let modelSignal: AbortSignal | undefined
    const model: ModelPort = {
      id: 'test:scripted',
      async *stream(request) {
        modelSignal = request.signal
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

    expect(modelSignal?.aborted).toBe(false)
    expect(await run.result).toEqual({
      stopReason: 'end',
      output: 'Hello.',
      usage: { inputTokens: 3, outputTokens: 2 },
    })
  })

  it('given a middleware hook or an output validator that never settles, when the caller aborts while it waits, then the run ends with aborted at once, without waiting for it', async () => {
    const stuck = () => new Promise<never>(() => {}) // e.g. a policy service that never answers
    const lookup: Tool = {
      name: 'lookup',
      description: 'Look something up.',
      inputSchema: { type: 'object' },
      effect: 'read',
      execute: () => 'found',
    }
    const toolThenText: ModelPort = {
      id: 'test:scripted',
      async *stream(request) {
        const called = request.messages.some((message) => message.role === 'tool')
        if (!called) yield { type: 'tool-call', callId: 'c1', name: 'lookup', input: '{}' }
        else yield { type: 'text-delta', delta: '{"ok":true}' }
        yield {
          type: 'finish',
          finishReason: { unified: called ? 'stop' : 'tool-calls' },
          usage: { inputTokens: 1, outputTokens: 1 },
        }
      },
    }
    const waiting: Middleware[] = [
      { beforeModel: stuck },
      { afterModel: stuck },
      { beforeTool: stuck },
      { afterTool: stuck },
    ]
    const agents = [
      ...waiting.map((middleware) =>
        defineAgent({
          name: 'hooked',
          model: toolThenText,
          tools: [lookup],
          middleware: [middleware],
          budget: { maxSteps: 3 },
        }),
      ),
      defineAgent({
        name: 'validated',
        model: toolThenText,
        tools: [lookup],
        output: {
          schema: { type: 'object' },
          validate: { '~standard': { version: 1, vendor: 'example', validate: stuck } },
        },
        budget: { maxSteps: 3 },
      }),
    ]

    for (const agent of agents) {
      const leave = new AbortController()
      const result = agent.run('Go.', { signal: leave.signal }).result
      await new Promise((resolve) => setTimeout(resolve, 5)) // the run is now waiting
      leave.abort()
      // A run that waited for the stuck hook would never settle: give up after 500 ms.
      let timer: ReturnType<typeof setTimeout> | undefined
      const hung = new Promise<'hung'>((resolve) => {
        timer = setTimeout(() => resolve('hung'), 500)
      })
      const outcome = await Promise.race([result, hung])
      clearTimeout(timer)
      expect(outcome).not.toBe('hung')
      expect(outcome).toMatchObject({ stopReason: 'aborted' })
    }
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

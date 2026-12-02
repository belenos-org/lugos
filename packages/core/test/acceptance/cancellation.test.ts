// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import { describe, expect, it } from 'vitest'
import type { AgentEvent, ModelPort, ModelRequest, RunHandle, Tool } from '../../src/index.ts'
import { defineAgent } from '../../src/index.ts'
import {
  deferred,
  fixedClock,
  scriptedModel,
  sequentialIds,
  textTurn,
  toolTurn,
} from '../support/scripted-model.ts'

const settings = () => ({ clock: fixedClock(), ids: sequentialIds() })
const terminal = (event: AgentEvent) => event.type === 'run.finished' || event.type === 'run.error'

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = []
  for await (const event of events) seen.push(event)
  return seen
}

/** Streams one delta, then waits for its signal and rejects with the signal's reason. */
function stallingModel(): ModelPort & { readonly requests: readonly ModelRequest[] } {
  const requests: ModelRequest[] = []
  return {
    id: 'test:stalling',
    requests,
    async *stream(request) {
      requests.push(request)
      yield { type: 'text-delta', delta: 'Hel' }
      await new Promise((_, reject) => {
        if (request.signal.aborted) reject(request.signal.reason)
        request.signal.addEventListener('abort', () => reject(request.signal.reason))
      })
    },
  }
}

/** A tool that starts, then settles only when the test says so, whatever its signal does. */
function stuckTool(settle: (signal: AbortSignal) => Promise<unknown>) {
  const started = deferred<AbortSignal>()
  const tool: Tool = {
    name: 'stuck',
    description: 'Never looks at its signal.',
    inputSchema: { type: 'object' },
    effect: 'read',
    execute(_, ctx) {
      started.resolve(ctx.signal)
      return settle(ctx.signal)
    },
  }
  return { tool, started: started.promise }
}

/** Runs `stuck` in step 1, aborts once it started, and returns every event of the run. */
async function abortDuringTool(
  settle: (signal: AbortSignal) => Promise<unknown>,
  afterAbort = () => {},
) {
  const controller = new AbortController()
  const { tool, started } = stuckTool(settle)
  const model = scriptedModel([toolTurn([['c1', 'stuck', '{}']]), textTurn(['never'])])
  const agent = defineAgent({
    name: 'a',
    model,
    tools: [tool],
    budget: { maxSteps: 2 },
    ...settings(),
  })
  const events = collect(agent.run('Go', { signal: controller.signal }))
  const signal = await started
  controller.abort()
  afterAbort()
  return { events: await events, signal, model }
}

/** Aborts a run once its model streamed a delta, and returns every event of the run. */
async function abortDuringStream() {
  const controller = new AbortController()
  const model = stallingModel()
  const run = defineAgent({ name: 'a', model, budget: { maxSteps: 1 }, ...settings() }).run('Go', {
    signal: controller.signal,
  })
  const events: AgentEvent[] = []
  for await (const event of run) {
    events.push(event)
    if (event.type === 'text.delta') controller.abort(new Error('the user left'))
  }
  return events
}

describe('cancellation and errors', () => {
  it('FR-X1: given an abort during a model stream, during a tool (including one that ignores its signal), or before run, when the signal fires, then the model or tool signal is aborted and the run ends with aborted at once, with nothing after it, and with a signal aborted before run the model is never called', async () => {
    // During a model stream, with a reason that is not an AbortError.
    const controller = new AbortController()
    const model = stallingModel()
    const run = defineAgent({ name: 'a', model, budget: { maxSteps: 1 }, ...settings() }).run(
      'Go',
      {
        signal: controller.signal,
      },
    )
    const streamed: AgentEvent[] = []
    for await (const event of run) {
      streamed.push(event)
      if (event.type === 'text.delta') controller.abort(new Error('the user left'))
    }
    expect(model.requests[0]?.signal.aborted).toBe(true)
    expect(streamed.map((event) => event.type)).toEqual([
      'run.started',
      'step.started',
      'text.delta',
      'usage',
      'run.finished',
    ])
    expect(streamed.at(-1)).toEqual({ type: 'run.finished', stopReason: 'aborted' })
    expect((await run.result).error).toBeUndefined()

    // During a tool that ignores its signal and settles right after the abort: the result is late.
    const late = deferred<string>()
    const ignored = await abortDuringTool(
      () => late.promise,
      () => late.resolve('late'),
    )
    expect(ignored.signal.aborted).toBe(true)
    expect(ignored.events.at(-1)).toEqual({ type: 'run.finished', stopReason: 'aborted' })
    expect(ignored.events.some((event) => event.type === 'tool.result')).toBe(false)
    expect(ignored.model.requests).toHaveLength(1)

    // During a tool that never settles: the run does not wait for it.
    const never = await abortDuringTool(() => new Promise(() => {}))
    expect(never.events.at(-1)).toEqual({ type: 'run.finished', stopReason: 'aborted' })

    // During a tool that honours its signal by rejecting.
    const honoured = await abortDuringTool(
      (signal) =>
        new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason))
        }),
    )
    expect(honoured.events.filter(terminal)).toEqual([
      { type: 'run.finished', stopReason: 'aborted' },
    ])

    // Before run.
    const before = new AbortController()
    before.abort()
    const unused = scriptedModel([textTurn(['never'])])
    const events = await collect(
      defineAgent({ name: 'a', model: unused, budget: { maxSteps: 1 }, ...settings() }).run('Go', {
        signal: before.signal,
      }),
    )
    expect(unused.requests).toHaveLength(0)
    expect(events).toEqual([
      { type: 'run.started', runId: 'id-1', agent: 'a', model: 'test:scripted' },
      { type: 'run.finished', stopReason: 'aborted' },
    ])
  })

  it('FR-X1: given an abort during a model stream whose port ignores its signal, when the signal fires, then the run ends with aborted at once and the model call is charged', async () => {
    const resume = deferred<void>()
    const closed = deferred<void>()
    const deaf: ModelPort = {
      id: 'test:deaf',
      async *stream() {
        try {
          yield { type: 'text-delta', delta: 'Hel' }
          await resume.promise
          yield { type: 'text-delta', delta: 'lo' }
        } finally {
          closed.resolve()
        }
      },
    }
    const controller = new AbortController()
    const run = defineAgent({ name: 'a', model: deaf, budget: { maxSteps: 1 }, ...settings() }).run(
      'Go',
      { signal: controller.signal },
    )
    const events: AgentEvent[] = []
    const drained = (async () => {
      for await (const event of run) {
        events.push(event)
        if (event.type === 'text.delta') controller.abort()
      }
      return 'ended'
    })()
    // Only microtasks separate the abort from the end of the run; a timer fires after them all.
    const timer = new Promise<string>((resolve) => setTimeout(() => resolve('stuck'), 0))
    const outcome = await Promise.race([drained, timer])
    resume.resolve()
    await drained
    await closed.promise
    expect(outcome).toBe('ended')
    expect(events.map((event) => event.type)).toEqual([
      'run.started',
      'step.started',
      'text.delta',
      'usage',
      'run.finished',
    ])
    expect(events.at(-1)).toEqual({ type: 'run.finished', stopReason: 'aborted' })
  })

  it('FR-X2: given the model stream fails, when the run handles it, then run.error is emitted with a serializable { name, message, code? }', async () => {
    const failure = Object.assign(new Error('upstream is down'), {
      name: 'ProviderError',
      code: 'provider_error',
      status: 503,
      response: { headers: new Map([['retry-after', '1']]) },
    })
    const midStream: ModelPort = {
      id: 'test:failing',
      async *stream() {
        yield { type: 'text-delta', delta: 'Hel' }
        throw failure
      },
    }
    const thrown = await collect(
      defineAgent({ name: 'a', model: midStream, budget: { maxSteps: 1 }, ...settings() }).run(
        'Go',
      ),
    )
    const error = { name: 'ProviderError', message: 'upstream is down', code: 'provider_error' }
    expect(thrown.at(-1)).toEqual({ type: 'run.error', error })
    expect(JSON.parse(JSON.stringify(thrown.at(-1)))).toEqual({ type: 'run.error', error })

    const notAnError: ModelPort = {
      id: 'test:odd',
      // biome-ignore lint/correctness/useYield: the model fails before its first part
      async *stream() {
        throw 'socket hang up'
      },
    }
    const odd = await defineAgent({ name: 'a', model: notAnError, budget: { maxSteps: 1 } }).run(
      'Go',
    ).result
    expect(odd.error).toEqual({ name: 'Error', message: 'socket hang up' })
    expect(odd.stopReason).toBeUndefined()

    const errorPart = scriptedModel([[{ type: 'error', error: failure }]])
    const fromPart = await defineAgent({
      name: 'a',
      model: errorPart,
      budget: { maxSteps: 1 },
    }).run('Go').result
    expect(fromPart.error).toEqual(error)
  })

  it('FR-C2: given any scripted scenario (end, max steps, budget, abort, denial, interrupt or model error), when the run completes, then exactly one terminal event is emitted, and it is the last one', async () => {
    const look: Tool = {
      name: 'look',
      description: 'Looks.',
      inputSchema: { type: 'object' },
      effect: 'read',
      execute: () => 'seen',
    }
    const lookTurn = toolTurn([['c1', 'look', '{}']])
    const agent = (model: ModelPort, maxSteps = 2, maxOutputTokens?: number) =>
      defineAgent({
        name: 'a',
        model,
        tools: [look],
        budget: maxOutputTokens === undefined ? { maxSteps } : { maxSteps, maxOutputTokens },
        ...settings(),
      })
    const aborted = () => {
      const controller = new AbortController()
      controller.abort()
      return controller.signal
    }
    const scenarios: readonly (readonly [
      string,
      () => RunHandle | Promise<AgentEvent[]>,
      string,
    ])[] = [
      ['end', () => agent(scriptedModel([textTurn(['ok'])])).run('Go'), 'end'],
      ['max steps', () => agent(scriptedModel([lookTurn]), 1).run('Go'), 'max_steps'],
      ['budget', () => agent(scriptedModel([lookTurn]), 2, 5).run('Go'), 'budget'],
      [
        'abort before run',
        () => agent(scriptedModel([textTurn(['ok'])])).run('Go', { signal: aborted() }),
        'aborted',
      ],
      ['abort during a model stream', () => abortDuringStream(), 'aborted'],
      [
        'abort during a tool',
        async () => (await abortDuringTool(() => new Promise(() => {}))).events,
        'aborted',
      ],
      [
        'denial',
        () =>
          defineAgent({
            name: 'a',
            model: scriptedModel([textTurn(['ok'])]),
            middleware: [{ beforeModel: () => ({ kind: 'deny', reason: 'no' }) }],
            budget: { maxSteps: 1 },
            ...settings(),
          }).run('Go'),
        'denied',
      ],
      [
        'interrupt',
        () =>
          defineAgent({
            name: 'a',
            model: scriptedModel([lookTurn]),
            tools: [{ ...look, needsApproval: true }],
            budget: { maxSteps: 2 },
            ...settings(),
          }).run('Go'),
        'interrupted',
      ],
      [
        'throwing middleware',
        () =>
          defineAgent({
            name: 'a',
            model: scriptedModel([textTurn(['ok'])]),
            middleware: [
              {
                beforeModel: () => {
                  throw new Error('hook failed')
                },
              },
            ],
            budget: { maxSteps: 1 },
            ...settings(),
          }).run('Go'),
        'error',
      ],
      [
        'interrupt from afterModel',
        () =>
          defineAgent({
            name: 'a',
            model: scriptedModel([textTurn(['ok'])]),
            middleware: [{ afterModel: () => ({ kind: 'interrupt', reason: 'ask' }) }],
            budget: { maxSteps: 1 },
            ...settings(),
          }).run('Go'),
        'error',
      ],
      [
        'interrupt from afterTool',
        () =>
          defineAgent({
            name: 'a',
            model: scriptedModel([lookTurn, textTurn(['ok'])]),
            tools: [look],
            middleware: [{ afterTool: () => ({ kind: 'interrupt', reason: 'ask' }) }],
            budget: { maxSteps: 2 },
            ...settings(),
          }).run('Go'),
        'error',
      ],
      [
        'model error',
        () => agent(scriptedModel([[{ type: 'error', error: new Error('cut') }]])).run('Go'),
        'error',
      ],
    ]
    for (const [name, start, expected] of scenarios) {
      const started = start()
      const events = started instanceof Promise ? await started : await collect(started)
      const ends = events.filter(terminal)
      const last = events.at(-1)
      const reached =
        last?.type === 'run.finished' ? last.stopReason : last?.type === 'run.error' && 'error'
      expect({ name, terminals: ends.length, reached }).toEqual({
        name,
        terminals: 1,
        reached: expected,
      })
    }
  })
})

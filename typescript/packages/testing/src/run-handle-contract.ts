// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Runner-agnostic contract suite for agent wrappers (ADR 0028): the RunHandle protocol that a
// wrapper such as a traced, audited or scored agent keeps. Cases throw an Error naming the broken
// rule; they import no test runner.
import {
  type Agent,
  type AgentEvent,
  defineAgent,
  LugosError,
  type ModelPort,
  type RunOptions,
} from '@lugos/core'
import type { ContractCase } from './contracts.ts'
import { expectSame } from './store-contracts.ts'

/** Returns the wrapper under test around `agent`, for example `(a) => tracedAgent(a, options)`. */
export type AgentWrapper = (agent: Agent) => Agent

/** A model that answers `ab`; with `hold`, it waits after `a` until its signal aborts. */
function model(hold = false) {
  const signals: AbortSignal[] = []
  const port: ModelPort = {
    id: 'contract:model',
    async *stream({ signal }) {
      signals.push(signal)
      yield { type: 'text-delta', delta: 'a' }
      if (hold) await new Promise((resolve) => signal.addEventListener('abort', resolve))
      signal.throwIfAborted()
      yield { type: 'text-delta', delta: 'b' }
      yield { type: 'finish', finishReason: { unified: 'stop' }, usage: { outputTokens: 2 } }
    },
  }
  return { port, signals }
}

/** An agent on `port`, with a fixed clock and sequential ids, so that two runs compare equal. */
function agentOn(port: ModelPort): Agent {
  let id = 0
  const ids = { next: () => `id-${++id}` }
  return defineAgent({
    name: 'contract',
    model: port,
    budget: { maxSteps: 1 },
    clock: { now: () => 0 },
    ids,
  })
}

async function all(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = []
  for await (const event of events) seen.push(event)
  return seen
}

/** The events left in `iterator`. */
const rest = (iterator: AsyncIterator<AgentEvent>) =>
  all({ [Symbol.asyncIterator]: () => iterator })

/** Pulls `iterator` up to its first text delta. */
async function firstDelta(iterator: AsyncIterator<AgentEvent>): Promise<void> {
  for (let next = await iterator.next(); next.done !== true; next = await iterator.next()) {
    if (next.value.type === 'text.delta') return
  }
  throw new Error('the run ended before its first text.delta')
}

async function consumed(what: string, consume: () => unknown): Promise<void> {
  const code = await Promise.resolve()
    .then(consume)
    .then(
      () => 'no error',
      (error: unknown) => (error instanceof LugosError ? error.code : String(error)),
    )
  expectSame(`${what} threw`, code, 'run_consumed')
}

/**
 * The run-handle contract cases. `wrap(agent)` returns the wrapper under test around `agent`, an
 * agent of the contract's own on a scripted model; each case wraps fresh agents.
 */
export function runHandleContract(wrap: AgentWrapper): ContractCase[] {
  const run = (hold = false, options: RunOptions = {}) => {
    const { port, signals } = model(hold)
    return { handle: wrap(agentOn(port)).run('Go', options), signals }
  }
  const plain = () => agentOn(model().port).run('Go')
  return [
    {
      name: "reading only result runs the run and gives the inner run's result",
      async run() {
        expectSame('result', await run().handle.result, await plain().result)
      },
    },
    {
      name: "iterating yields the inner run's events unchanged, then result gives its result",
      async run() {
        const { handle } = run()
        expectSame('events', await all(handle), await all(plain()))
        expectSame('result', await handle.result, await plain().result)
      },
    },
    {
      name: 'a second iteration, or one after result was read, throws LugosError run_consumed',
      async run() {
        const first = run().handle
        await all(first)
        await consumed('a second iteration', () => first[Symbol.asyncIterator]())
        const second = run().handle
        await second.result
        await consumed('an iteration after result', () => second[Symbol.asyncIterator]())
      },
    },
    {
      name: 'result read while iterating resolves once the iteration ends, every event to the iterator',
      async run() {
        const { handle } = run()
        const iterator = handle[Symbol.asyncIterator]()
        const first = await iterator.next()
        const result = handle.result
        expectSame('events', [first.value, ...(await rest(iterator))], await all(plain()))
        expectSame('result', await result, await plain().result)
      },
    },
    {
      name: 'breaking out before result is read aborts the model call, and the run ends aborted',
      async run() {
        const { handle, signals } = run(true)
        const iterator = handle[Symbol.asyncIterator]()
        await firstDelta(iterator)
        const closing = iterator.return?.()
        expectSame('model signal aborted', signals[0]?.aborted, true)
        await closing
        expectSame('stop reason', (await handle.result).stopReason, 'aborted')
      },
    },
    {
      name: 'breaking out after result was read leaves the run to end, and result gives its end',
      async run() {
        const { handle, signals } = run()
        const iterator = handle[Symbol.asyncIterator]()
        await firstDelta(iterator)
        const result = handle.result
        await iterator.return?.()
        expectSame('result', await result, await plain().result)
        expectSame('model signal aborted', signals[0]?.aborted, false)
      },
    },
    {
      name: "the caller's signal reaches the model call: aborting it ends the run aborted",
      async run() {
        const caller = new AbortController()
        const { handle, signals } = run(true, { signal: caller.signal })
        const iterator = handle[Symbol.asyncIterator]()
        await firstDelta(iterator)
        caller.abort()
        expectSame('model signal aborted', signals[0]?.aborted, true)
        await rest(iterator)
        expectSame('stop reason', (await handle.result).stopReason, 'aborted')
      },
    },
    {
      name: 'run options reach the inner run: a per-run model replaces the agent model',
      async run() {
        const other = model()
        const { handle, signals } = run(false, { model: other.port })
        expectSame('result', await handle.result, await plain().result)
        expectSame(
          'model calls of the per-run model, then of the agent',
          [other.signals.length, signals.length],
          [1, 0],
        )
      },
    },
  ]
}

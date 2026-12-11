// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The cases of runHandleContract, each checked against wrappers that break its rule: each case
// fails on the violation it names. These guard the contract suite itself; how a wrapper author
// uses it is in test/usage/check-an-agent-wrapper-with-the-run-handle-contract.test.ts.
import type { Agent, AgentEvent, RunHandle } from '@lugos/core'
import { type AgentWrapper, runHandleContract } from '@lugos/testing/contracts'
import { describe, expect, it } from 'vitest'

/** The names of the cases whose name holds `fragment` (all by default) that reject for `wrap`. */
async function failing(wrap: AgentWrapper, fragment = '') {
  const cases = runHandleContract(wrap).filter((c) => c.name.includes(fragment))
  expect(cases.length).toBeGreaterThan(0)
  const failed: string[] = []
  for (const { name, run } of cases) await run().catch(() => failed.push(name))
  return failed
}

/** A handle over `events` and `result` that hands its events to every consumer. */
const shared = (
  events: () => AsyncIterator<AgentEvent>,
  result: () => RunHandle['result'],
): RunHandle => ({
  [Symbol.asyncIterator]: events,
  get result() {
    return result()
  },
})

describe('runHandleContract', () => {
  it('holds eight distinct cases, and the core agent, unwrapped, passes each', async () => {
    const names = runHandleContract((agent) => agent).map((c) => c.name)
    expect(names).toHaveLength(8)
    expect(new Set(names).size).toBe(names.length)
    expect(await failing((agent) => agent)).toEqual([])
  })

  it.each([
    [
      'run_consumed',
      // Each consumer gets a run of its own: no consumer is refused.
      (agent: Agent): Agent => ({
        name: agent.name,
        run: (input, options) =>
          shared(
            () => agent.run(input, options)[Symbol.asyncIterator](),
            () => agent.run(input, options).result,
          ),
      }),
    ],
    [
      "the caller's signal",
      (agent: Agent): Agent => ({
        name: agent.name,
        run(input, options = {}) {
          const { signal, ...rest } = options
          return agent.run(input, rest)
        },
      }),
    ],
    [
      'run options',
      (agent: Agent): Agent => ({ name: agent.name, run: (input) => agent.run(input) }),
    ],
    [
      'breaking out before result',
      // The iterator's return() is lost: breaking out leaves the run waiting.
      (agent: Agent): Agent => ({
        name: agent.name,
        run(input, options) {
          const inner = agent.run(input, options)
          let source: AsyncIterator<AgentEvent> | undefined
          return shared(
            () => {
              source ??= inner[Symbol.asyncIterator]()
              const from = source
              return { next: () => from.next() }
            },
            () => inner.result,
          )
        },
      }),
    ],
    [
      'yields the inner run',
      (agent: Agent): Agent => ({
        name: agent.name,
        run(input, options) {
          const inner = agent.run(input, options)
          async function* withoutDeltas() {
            for await (const event of inner) if (event.type !== 'text.delta') yield event
          }
          const events = withoutDeltas()
          return shared(
            () => events,
            () => inner.result,
          )
        },
      }),
    ],
    [
      'reading only result',
      (agent: Agent): Agent => ({
        name: agent.name,
        run(input, options) {
          const inner = agent.run(input, options)
          // The result of a run that never ran.
          return shared(
            () => inner[Symbol.asyncIterator](),
            async () => ({ stopReason: 'end', usage: { inputTokens: 0, outputTokens: 0 } }),
          )
        },
      }),
    ],
  ])('a wrapper that breaks the rule of "%s" fails that case', async (fragment, wrap) => {
    // Only the named cases run: a broken wrapper may leave the others waiting for ever.
    expect(await failing(wrap, fragment)).toHaveLength(1)
  })
})

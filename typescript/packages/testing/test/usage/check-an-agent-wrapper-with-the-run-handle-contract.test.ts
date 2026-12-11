// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: check an agent wrapper you wrote, such as one that counts or logs runs, with
// runHandleContract. A wrapper takes an agent and returns one that anything taking an `Agent`
// accepts; its run handle must keep the protocol of every run: one consumer, `result` alone runs
// the run, an early break aborts it, and the caller's signal and options reach the inner run.
// tracedAgent, auditedAgent and scoredAgent pass the same cases.
import type { Agent, AgentEvent } from '@lugos/core'
import { type AgentWrapper, type ContractCase, runHandleContract } from '@lugos/testing/contracts'
import { describe, expect, expectTypeOf, it } from 'vitest'

/** Counts the runs each agent starts: it hands the inner run's handle back unchanged. */
const started = new Map<string, number>()
const counted: AgentWrapper = (agent) => ({
  name: agent.name,
  run(input, options) {
    started.set(agent.name, (started.get(agent.name) ?? 0) + 1)
    return agent.run(input, options)
  },
})

/** Runs every case and returns the names of those that rejected. */
const failing = async (cases: readonly ContractCase[]) => {
  const failed: string[] = []
  for (const { name, run } of cases) await run().catch(() => failed.push(name))
  return failed
}

describe('given a wrapper that counts runs, when each contract case is registered as a test, then each passes', () => {
  for (const { name, run } of runHandleContract(counted)) it(name, run)
})

describe('check an agent wrapper with the run-handle contract', () => {
  it('given a wrapper that hands back the inner handle, when the contract runs, then every case passes and the wrapper counted its runs', async () => {
    started.clear()
    expect(await failing(runHandleContract(counted))).toEqual([])
    expect(started.get('contract')).toBeGreaterThan(0)
    expectTypeOf(counted).toEqualTypeOf<(agent: Agent) => Agent>()
    expectTypeOf(runHandleContract).returns.toEqualTypeOf<ContractCase[]>()
  })

  it('given a wrapper that re-yields the events through a generator of its own, when the contract runs, then the cases it breaks fail with the rule they name', async () => {
    const log: string[] = []
    const logged: AgentWrapper = (agent) => ({
      name: agent.name,
      run(input, options) {
        const inner = agent.run(input, options)
        async function* events(): AsyncGenerator<AgentEvent> {
          for await (const event of inner) {
            log.push(event.type)
            yield event
          }
        }
        // The bugs: a generator can be iterated twice, and `result` skips the log.
        const stream = events()
        return {
          [Symbol.asyncIterator]: () => stream,
          get result() {
            return inner.result
          },
        }
      },
    })
    const cases = runHandleContract(logged)
    const consumedTwice = cases.find((c) => c.name.includes('run_consumed'))
    await expect(consumedTwice?.run()).rejects.toThrow(
      'a second iteration threw: expected "run_consumed", got "no error"',
    )
  })
})

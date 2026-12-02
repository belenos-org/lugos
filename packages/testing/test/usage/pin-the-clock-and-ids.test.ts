// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: make a run repeatable by pinning its time and ids with fixedClock and sequentialIds.
// Without them an agent reads the system time and draws random UUIDs, so two runs of the same
// test differ. FR-K1 (script-a-model.test.ts) shows them beside a scripted model.
import { type AgentEvent, type Clock, defineAgent, type IdGen } from '@lugos/core'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { describe, expect, expectTypeOf, it } from 'vitest'

describe('pin the clock and the ids', () => {
  it('given an agent with fixedClock and sequentialIds, when the same test runs twice, then both runs emit the same events, byte for byte, with ids run-1, run-2…; without a prefix the ids are id-1, id-2…, and each generator counts on its own', async () => {
    const runOnce = async () => {
      const agent = defineAgent({
        name: 'greeter',
        model: fakeModel([
          [
            { type: 'text-delta', delta: 'Hi' },
            { type: 'finish', finishReason: { unified: 'stop' } },
          ],
        ]),
        budget: { maxSteps: 1 },
        clock: fixedClock(Date.UTC(2026, 0, 1), 1_000),
        ids: sequentialIds('run-'),
      })
      const events: AgentEvent[] = []
      for await (const event of agent.run('Hello')) events.push(event)
      return events
    }

    const first = await runOnce()
    expect(JSON.stringify(await runOnce())).toBe(JSON.stringify(first))
    expect(first[0]).toMatchObject({ type: 'run.started', runId: 'run-1' })
    expect(first.find((event) => event.type === 'text.delta')).toMatchObject({
      messageId: 'run-2',
    })

    // Without a prefix, ids are id-1, id-2…; each generator counts on its own.
    const ids = sequentialIds()
    expect([ids.next(), ids.next()]).toEqual(['id-1', 'id-2'])
    const messages = sequentialIds('msg_')
    const runs = sequentialIds('run_')
    expect([messages.next(), runs.next(), messages.next()]).toEqual(['msg_1', 'run_1', 'msg_2'])
    expectTypeOf(ids).toEqualTypeOf<IdGen>()
  })

  it('given fixedClock(start, step), when now() is read, then it returns start first and advances by step on each reading; without a step it never advances', () => {
    const clock = fixedClock(10, 5)
    expect([clock.now(), clock.now(), clock.now()]).toEqual([10, 15, 20])

    // The most common surprise: a clock without a step stays at start, so every duration is 0.
    const frozen = fixedClock(Date.UTC(2026, 0, 1))
    expect(frozen.now() - frozen.now()).toBe(0)

    // Each clock keeps its own time.
    const a = fixedClock(3)
    const b = fixedClock(100, 1)
    expect([a.now(), b.now(), a.now(), b.now()]).toEqual([3, 100, 3, 101])
    expectTypeOf(clock).toEqualTypeOf<Clock>()
  })
})

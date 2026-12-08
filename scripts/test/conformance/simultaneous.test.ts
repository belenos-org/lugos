// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// lugos-u48 (M16 J-1 follow-up): the generator explores tool calls that settle in the same tick,
// not only one macrotask apart, so that "exact under every completion order" covers the batch
// groupings J-1 broke. Equal ranks in an order release their calls together.
import { defineAgent, type Tool } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { type CodeScenario, generateFixture, orderPairs } from '../../conformance/events.ts'

/**
 * Two read calls, each returning how many calls started executing while it waited a few
 * microtasks: 1 when the calls are released one macrotask apart, in either order, and 2 for the
 * call released first when both are released together. Declared `exact`, so the generator must
 * find the grouping that changes it.
 */
function together(): CodeScenario {
  const started: string[] = []
  const tool = (name: string): Tool => ({
    name,
    description: `The ${name} tool.`,
    inputSchema: { type: 'object' },
    effect: 'read',
    execute: async () => {
      const before = started.length
      started.push(name)
      for (let hop = 0; hop < 50; hop++) await Promise.resolve()
      return String(started.length - before)
    },
  })
  return {
    driver: 'code',
    source: 'packages/core/test/acceptance/tool-loop.test.ts',
    case: 'planted-together',
    title: 'planted: two parallel read calls',
    exact: true,
    parallel: 2,
    setup: { ids: { prefix: 'id-' } },
    async run(harness) {
      started.length = 0
      const agent = defineAgent({
        name: 'reader',
        model: harness.scripted('test:scripted', [
          [
            { type: 'tool-call', callId: 'c1', name: 'left', input: '{}' },
            { type: 'tool-call', callId: 'c2', name: 'right', input: '{}' },
            { type: 'finish', finishReason: { unified: 'tool-calls' } },
          ],
        ]),
        tools: [harness.gate(tool('left')), harness.gate(tool('right'))],
        budget: { maxSteps: 1 },
        ...harness.settings(0, 1, 'id-'),
      })
      await harness.record(agent.run('Read both.'))
    },
  }
}

describe('lugos-u48: simultaneous settles', () => {
  it('runs every permutation pair, then every permutation of one phase cut into groups', () => {
    // (n!)² permutation pairs, plus per phase n! permutations × (2^(n−1) − 1) cuts with a tie.
    expect([1, 2, 3, 4].map((n) => orderPairs(n).length)).toEqual([1, 8, 72, 912])
    const pairs = orderPairs(3)
    // All three together, released in the order 2, 0, 1 (the first-started settles last).
    expect(pairs).toContainEqual({
      check: [2, 0, 1],
      execution: [0, 1, 2],
      together: { check: [true, true] },
    })
    // One alone, then two together, in the execution phase.
    expect(pairs).toContainEqual({
      check: [0, 1, 2],
      execution: [1, 0, 2],
      together: { execution: [false, true] },
    })
  })

  it('samples groupings beyond four calls, with every call released together', () => {
    const pairs = orderPairs(5)
    const all = [true, true, true, true]
    expect(pairs).toContainEqual({
      check: [0, 1, 2, 3, 4],
      execution: [0, 1, 2, 3, 4],
      together: { check: all },
    })
    expect(pairs).toContainEqual({
      check: [0, 1, 2, 3, 4],
      execution: [0, 1, 2, 3, 4],
      together: { execution: all },
    })
    expect(pairs.filter((pair) => pair.together !== undefined)).toHaveLength(18)
  })

  it('fails a scenario declared exact whose output changes only when calls settle together', async () => {
    await expect(generateFixture(together())).rejects.toThrow(
      'packages/core/test/acceptance/tool-loop.test.ts#planted-together is declared exact, but its output depends on the order in which the calls complete their check phase',
    )
  })
})

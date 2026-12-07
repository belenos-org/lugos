// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import { describe, expect, it } from 'vitest'
import type { AgentEvent, ModelPort, Tool } from '../../src/index.ts'
import { defineAgent } from '../../src/index.ts'
import { fixedClock, sequentialIds, toolTurn } from '../support/scripted-model.ts'

const steps = 10_000

/** A model that asks for the `noop` tool at every step. */
const looping: ModelPort = {
  id: 'test:looping',
  async *stream() {
    yield* toolTurn([['c', 'noop', '{}']])
  },
}

const noop: Tool = {
  name: 'noop',
  description: 'Does nothing.',
  inputSchema: { type: 'object' },
  effect: 'read',
  execute: () => null,
}

describe('a long run (regression lugos-ho1)', () => {
  // The timeout is the time bound: a loop whose cost grows with each step does not finish in it.
  it(`given a model that calls a tool at every step, when the run lasts ${steps} steps, then it ends with max_steps and exactly one terminal event`, async () => {
    const agent = defineAgent({
      name: 'long',
      model: looping,
      tools: [noop],
      budget: { maxSteps: steps },
      clock: fixedClock(),
      ids: sequentialIds(),
    })

    let started = 0
    const terminals: AgentEvent[] = []
    for await (const event of agent.run('go')) {
      if (event.type === 'step.started') started++
      if (event.type === 'run.finished' || event.type === 'run.error') terminals.push(event)
    }

    expect(started).toBe(steps)
    expect(terminals).toEqual([{ type: 'run.finished', stopReason: 'max_steps' }])
  }, 30_000)
})

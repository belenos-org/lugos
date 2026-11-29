// SPDX-License-Identifier: CECILL-C
// RunOptions.model (ADR 0005, section 2): a per-run model, for example one holding a personal key.
import { describe, expect, it } from 'vitest'
import type { ModelPort, SerializedRunState, Tool } from '../../src/index.ts'
import { defineAgent, LugosConfigError } from '../../src/index.ts'
import {
  fixedClock,
  scriptedModel,
  sequentialIds,
  textTurn,
  toolTurn,
} from '../support/scripted-model.ts'

const send: Tool = {
  name: 'send',
  description: 'Sends.',
  inputSchema: { type: 'object' },
  effect: 'external',
  needsApproval: true,
  execute: () => 'sent',
}

describe('a per-run model', () => {
  it('replaces the agent model for that run only, also on resume, and must have the same id', async () => {
    const shared = scriptedModel([textTurn(['shared'])])
    const personal = scriptedModel([toolTurn([['c1', 'send', '{}']])])
    const resumer = scriptedModel([textTurn(['resumed'])])
    const agent = defineAgent({
      name: 'a',
      model: shared,
      tools: [send],
      budget: { maxSteps: 3, maxCost: { amount: 1, currency: 'EUR' } },
      prices: { [shared.id]: { currency: 'EUR', inputPerMillion: 1, outputPerMillion: 1 } },
      clock: fixedClock(),
      ids: sequentialIds(),
    })

    const paused = await agent.run('Send.', { model: personal }).result
    expect(personal.requests).toHaveLength(1)
    expect(shared.requests).toHaveLength(0)
    expect(paused.cost?.currency).toBe('EUR')
    if (paused.state === undefined) throw new Error('not interrupted')

    const state: SerializedRunState = JSON.parse(JSON.stringify(paused.state))
    const approvals = Object.fromEntries(
      state.approvals.map((request) => [request.requestId, { answer: 'approved' as const }]),
    )
    const resumed = await agent.run(undefined, { resume: state, approvals, model: resumer }).result
    expect(resumed).toMatchObject({ stopReason: 'end', output: 'resumed' })
    expect(resumer.requests).toHaveLength(1)

    expect((await agent.run('Hi').result).output).toBe('shared')
    expect(shared.requests).toHaveLength(1)
    expect(personal.requests).toHaveLength(1)

    const other: ModelPort = { ...scriptedModel([]), id: 'test:other' }
    expect(() => agent.run('Hi', { model: other })).toThrow(LugosConfigError)
  })
})

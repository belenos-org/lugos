// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// RunOptions.model (ADR 0005, section 2): a per-run model, for example one holding a personal key.
import { describe, expect, it } from 'vitest'
import type { AgentEvent, ModelPort, SerializedRunState, Tool } from '../../src/index.ts'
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
      budget: { maxSteps: 3, maxOutputTokens: 100 },
      clock: fixedClock(),
      ids: sequentialIds(),
    })

    const paused = await agent.run('Send.', { model: personal }).result
    expect(personal.requests).toHaveLength(1)
    expect(shared.requests).toHaveLength(0)
    expect(paused.usage).toEqual({ inputTokens: 10, outputTokens: 5 })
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

  it("FR-MD1: given an agent whose model id is a:m, a run with a per-run model of the same id, and a resume, when they run, then each run.started carries model: 'a:m'", async () => {
    const model = (turns: Parameters<typeof scriptedModel>[0]) => ({
      ...scriptedModel(turns),
      id: 'a:m',
    })
    const agent = defineAgent({
      name: 'a',
      model: model([textTurn(['agent'])]),
      tools: [send],
      budget: { maxSteps: 3 },
      clock: fixedClock(),
      ids: sequentialIds(),
    })
    const started = async (events: AsyncIterable<AgentEvent>) => {
      const seen: AgentEvent[] = []
      for await (const event of events) seen.push(event)
      return { first: seen[0], seen }
    }

    const own = await started(agent.run('Hi'))
    const perRun = await started(
      agent.run('Send.', { model: model([toolTurn([['c1', 'send', '{}']])]) }),
    )
    const interrupt = perRun.seen.find((event) => event.type === 'interrupt')
    if (interrupt?.type !== 'interrupt') throw new Error('not interrupted')
    const state: SerializedRunState = JSON.parse(JSON.stringify(interrupt.state))
    const approvals = { [interrupt.request.requestId]: { answer: 'approved' as const } }
    const resumed = await started(
      agent.run(undefined, { resume: state, approvals, model: model([textTurn(['sent'])]) }),
    )
    for (const { first } of [own, perRun, resumed]) {
      expect(first).toMatchObject({ type: 'run.started', model: 'a:m' })
    }
  })
})

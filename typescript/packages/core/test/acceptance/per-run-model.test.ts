// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// RunOptions.model (ADR 0005, section 2): a per-run model, for example one holding a personal key.
import { describe, expect, it } from 'vitest'
import type { AgentEvent, SerializedRunState, Tool } from '../../src/index.ts'
import { defineAgent } from '../../src/index.ts'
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

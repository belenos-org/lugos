// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The `prepare-model` command and the `prepared` input of the pure state machine (M13, ADR 0016,
// section 2): `transition` stays pure, and an agent without a preparing middleware is unchanged.
import { describe, expect, it } from 'vitest'
import type { RunState } from '../../src/domain/run-state.ts'
import { initialRunState } from '../../src/domain/run-state.ts'
import type { Command, LoopInput } from '../../src/domain/transition.ts'
import { transition } from '../../src/domain/transition.ts'
import type { AgentEvent, Middleware, ModelRequest } from '../../src/index.ts'
import { defineAgent } from '../../src/index.ts'
import {
  fixedClock,
  scriptedModel,
  sequentialIds,
  textTurn,
  toolTurn,
} from '../support/scripted-model.ts'

const system = { role: 'system' as const, content: 'Answer.' }
const user = { role: 'user' as const, content: [{ type: 'text' as const, text: 'Hi' }] }
const look = { name: 'look', description: 'Looks.', inputSchema: { type: 'object' } }
const start: LoopInput = { type: 'start', runId: 'r', at: 7, model: 'm' }
const proceed: LoopInput = {
  type: 'decided',
  consult: { type: 'consult', hook: 'beforeModel', step: 1 },
  decision: { kind: 'proceed' },
}
const kinds = (commands: readonly Command[]) =>
  commands.map((command) => (command.type === 'emit' ? command.event.type : command.type))

/** Applies the saves at once, as a run without a store does, and returns every command. */
function settle(state: RunState, input: LoopInput) {
  let next = transition(state, input)
  const commands: Command[] = [...next.commands]
  while (next.commands.at(-1)?.type === 'save') {
    next = transition(next.state, { type: 'saved' })
    commands.push(...next.commands)
  }
  return { state: next.state, commands }
}

/** The request a model received, without its signal. */
const sent = ({ signal: _, ...request }: ModelRequest) => request

describe('the prepare-model command', () => {
  it('FR-CTX3: given an agent whose middleware implements only the four decision hooks, when a run is made, then no prepare-model command is issued, and every request deep-equals the request of the same run at 5fedb32', async () => {
    const decided = settle(
      initialRunState('a', [system, user], {
        budget: { maxSteps: 1 },
        tools: [look],
        hooks: ['beforeModel', 'afterModel', 'beforeTool', 'afterTool'],
      }),
      start,
    )
    const next = settle(decided.state, proceed)
    expect(kinds([...decided.commands, ...next.commands])).toEqual([
      'save',
      'run.started',
      'consult',
      'save',
      'step.started',
      'call-model',
    ])

    const proceeds: Middleware = {
      beforeModel: () => ({ kind: 'proceed' }),
      afterModel: () => ({ kind: 'proceed' }),
      beforeTool: () => ({ kind: 'proceed' }),
      afterTool: () => ({ kind: 'proceed' }),
    }
    const model = scriptedModel([toolTurn([['c1', 'look', '{}']]), textTurn(['Done.'])])
    const agent = defineAgent({
      name: 'decider',
      instructions: 'Answer.',
      model,
      tools: [{ ...look, effect: 'read', execute: () => 'seen' }],
      middleware: [proceeds],
      budget: { maxSteps: 2, maxOutputTokens: 100 },
      clock: fixedClock(),
      ids: sequentialIds(),
    })
    const events: AgentEvent[] = []
    for await (const event of agent.run('Look.')) events.push(event)

    // The requests of this run at 5fedb32.
    const first = [system, { role: 'user', content: [{ type: 'text', text: 'Look.' }] }]
    const reply = {
      role: 'assistant',
      content: [{ type: 'tool-call', callId: 'c1', name: 'look', input: '{}' }],
    }
    const results = {
      role: 'tool',
      content: [{ type: 'tool-result', callId: 'c1', name: 'look', kind: 'value', output: 'seen' }],
    }
    const base = { tools: [look], toolChoice: 'auto', responseFormat: { type: 'text' } }
    expect(model.requests.map(sent)).toEqual([
      { messages: first, ...base, maxOutputTokens: 100 },
      { messages: [...first, reply, results], ...base, maxOutputTokens: 95 },
    ])
    expect(events.at(-1)).toEqual({ type: 'run.finished', stopReason: 'end', output: 'Done.' })
  })

  it('FR-CTX31: given transition() given one state and one prepared input twice, then a state whose agent has a preparing middleware at the start of a step, when it is called, then the two results are deep-equal, and the second issues one prepare-model command and no other command or event', () => {
    const preparing = initialRunState('a', [system, user], {
      budget: { maxSteps: 2 },
      tools: [look],
      hooks: ['beforeModel'],
      prepares: true,
    })
    const started = settle(preparing, start)
    expect(kinds(started.commands)).toEqual(['save', 'run.started', 'consult'])

    const atStep = transition(started.state, proceed)
    expect(atStep.commands).toEqual([
      { type: 'prepare-model', step: 1, request: { messages: [system, user], tools: [look] } },
    ])
    expect(atStep.state.step).toBe(0)

    const extra = { role: 'user' as const, content: [{ type: 'text' as const, text: 'Recall.' }] }
    const input: LoopInput = {
      type: 'prepared',
      request: { messages: [system, extra, user], tools: [] },
    }
    const once = transition(atStep.state, input)
    const twice = transition(atStep.state, input)
    expect(once).toEqual(twice)
    // The prepared request is sent once the model save point is applied; the state keeps the
    // untransformed transcript.
    const applied = transition(once.state, { type: 'saved' })
    expect(applied.commands).toEqual([
      { type: 'emit', event: { type: 'step.started', step: 1 } },
      {
        type: 'call-model',
        request: {
          messages: [system, extra, user],
          tools: [],
          toolChoice: 'auto',
          responseFormat: { type: 'text' },
        },
      },
    ])
    expect(applied.state.messages).toEqual([system, user])
  })
})

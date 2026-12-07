// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: run an agent with a model built for one user, for example with that user's own API key,
// so that the credential stays in the caller's closure: RunOptions.model replaces the agent's
// model for one run, and must have the same id so that policies keyed by model id still apply.
// Guide: packages/core/README.md, API surface, `RunOptions.model`.

import {
  type AgentEvent,
  defineAgent,
  LugosConfigError,
  type ModelPort,
  type ModelStreamPart,
  type Tool,
} from '@lugos/core'
import { describe, expect, it } from 'vitest'

/** A model adapter as an application builds one: the key is read from a callback at each model call. */
function keyedModel(
  id: string,
  apiKey: () => string,
  used: string[],
  turns: readonly (readonly ModelStreamPart[])[],
) {
  let calls = 0
  const model: ModelPort = {
    id,
    async *stream() {
      used.push(apiKey())
      const turn = turns[calls++]
      if (turn === undefined) throw new Error(`no scripted turn for model call ${calls}`)
      yield* turn
    },
  }
  return model
}

const say = (text: string): ModelStreamPart[] => [
  { type: 'text-delta', delta: text },
  {
    type: 'finish',
    finishReason: { unified: 'stop' },
    usage: { inputTokens: 10, outputTokens: 5 },
  },
]

describe("run with the user's own model", () => {
  it('given an agent and a per-run model of the same id, when a user runs it, then the run uses the per-run model, run.started names the model id and no event or state holds the key; a resumed run uses the agent model unless the per-run model is given again; and a per-run model with another id throws LugosConfigError', async () => {
    // A run with the user's model, then a run interrupted and resumed.
    {
      const used: string[] = []
      const approve: Tool = {
        name: 'approve',
        description: 'Needs a human.',
        inputSchema: { type: 'object' },
        effect: 'write',
        needsApproval: true,
        execute: () => 'ok',
      }
      const callApprove: ModelStreamPart[] = [
        { type: 'tool-call', callId: 'c1', name: 'approve', input: '{}' },
        {
          type: 'finish',
          finishReason: { unified: 'tool-calls' },
          usage: { inputTokens: 1, outputTokens: 1 },
        },
      ]
      const shared = keyedModel('acme:large', () => 'shared-key', used, [
        say('Resumed on the shared model.'),
      ])
      const agent = defineAgent({
        name: 'assistant',
        model: shared,
        tools: [approve],
        budget: { maxSteps: 3 },
      })
      const users = keyedModel('acme:large', () => 'user-7-key', used, [
        say('From your model.'),
        callApprove,
        say('Resumed on your model.'),
      ])

      // A run with the user's model.
      const run = agent.run('Hi', { model: users })
      const events: AgentEvent[] = []
      for await (const event of run) events.push(event)
      expect(used).toEqual(['user-7-key'])
      expect(events[0]).toMatchObject({ type: 'run.started', model: 'acme:large' })
      expect((await run.result).output).toBe('From your model.')
      expect(JSON.stringify(events)).not.toContain('user-7-key')

      // A run interrupted for approval: its state holds no key, and the model is not kept in it.
      const paused = await agent.run('Do it.', { model: users }).result
      const state = paused.state
      if (state === undefined) throw new Error('an interrupted run carries its state')
      expect(JSON.stringify(state)).not.toContain('user-7-key')
      const approvals = { [state.approvals[0]?.requestId ?? '']: { answer: 'approved' as const } }

      // Resumed without model: the agent's model answers.
      const resumed: AgentEvent[] = []
      for await (const event of agent.run(undefined, { resume: state, approvals })) {
        resumed.push(event)
      }
      expect(resumed[0]).toMatchObject({ type: 'run.started', model: 'acme:large' })
      // Resumed with the user's model again: that model answers.
      const again = await agent.run(undefined, { resume: state, approvals, model: users }).result
      expect(again.output).toBe('Resumed on your model.')
      expect(used).toEqual(['user-7-key', 'user-7-key', 'shared-key', 'user-7-key'])
    }
    // A per-run model with another id is refused: a run cannot switch models behind a policy keyed by model id.
    {
      const used: string[] = []
      const agent = defineAgent({
        name: 'assistant',
        model: keyedModel('acme:large', () => 'k', used, []),
        budget: { maxSteps: 1 },
      })
      const other = keyedModel('acme:small', () => 'k', used, [])

      expect(() => agent.run('Hi', { model: other })).toThrow(LugosConfigError)
      expect(() => agent.run('Hi', { model: other })).toThrow(
        'a per-run model must have the id acme:large, not acme:small',
      )
      expect(used).toEqual([])
    }
  })
})

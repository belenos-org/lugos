// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A call whose input this process cannot read, though the process that began it could (ADR 0008,
// section 5, amended on 12 December 2026, `lugos-k8d`): Python reads `NaN` as a number, JSON does
// not have it. The cases of a missing tool are in packages/hitl/test/acceptance/missing-tool.test.ts.
import { describe, expect, it } from 'vitest'
import type { JournalEntry, ModelPort, SerializedRunState } from '../../src/index.ts'
import { defineAgent } from '../../src/index.ts'
import { savePort } from '../support/save-port.ts'

const call = { callId: 'c1', name: 'pay', input: '{"amount":NaN}' }
const key = 'r:1:0'
const message = 'Invalid input: not valid JSON'
const model: ModelPort = {
  id: 'test:model',
  async *stream() {
    yield { type: 'text-delta', delta: 'ok' }
    yield { type: 'finish', finishReason: { unified: 'stop' } }
  },
}
const resume: SerializedRunState = {
  version: 1,
  runId: 'r',
  agent: 'a',
  messages: [
    { role: 'user', content: [{ type: 'text', text: 'pay' }] },
    { role: 'assistant', content: [{ type: 'tool-call', ...call }] },
  ],
  step: 1,
  usage: { inputTokens: 0, outputTokens: 0 },
  pendingToolCalls: [],
  toolResults: [],
  approvals: [],
  saved: { point: 'reply' },
}

describe('an input refused before the hooks, at recovery', () => {
  it('given a call whose input is not JSON, when the run recovers, then a saved outcome is used, a begun call reads tool_outcome_unknown and any other input_invalid, and the tool does not run', async () => {
    const cases: readonly (readonly [readonly JournalEntry[], unknown])[] = [
      [[], { code: 'input_invalid', message }],
      [[{ key }], { code: 'tool_outcome_unknown', message }],
      [[{ key, outcome: { type: 'returned', value: 'paid' } }], 'paid'],
      [
        [{ key, outcome: { type: 'threw', error: { name: 'Error', message: 'refused' } } }],
        { code: 'tool_failed', message: 'Error: refused' },
      ],
    ]
    for (const [journal, output] of cases) {
      let runs = 0
      const agent = defineAgent({
        name: 'a',
        model,
        budget: { maxSteps: 2 },
        tools: [
          {
            name: 'pay',
            description: 'Pays.',
            inputSchema: { type: 'object' },
            effect: 'external',
            execute: () => ++runs,
          },
        ],
      })
      const durable = savePort({ journal })
      const events = await durable.collect(agent.run(undefined, { resume, approvals: {}, durable }))
      const read = events.flatMap((event) =>
        event.type === 'tool.result' ? [event.result.output] : [],
      )
      expect({ read, runs }).toEqual({ read: [output], runs: 0 })
      expect(events.at(-1)).toMatchObject({ type: 'run.finished', stopReason: 'end' })
    }
  })
})

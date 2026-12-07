// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: keep a good production run as a regression case, save the golden set as JSONL, and
// replay it against a later version of the agent.
import { type AgentEvent, defineAgent, LugosConfigError, type Tool } from '@lugos/core'
import {
  caseFromRun,
  type Expected,
  formatCases,
  type RunCase,
  type RunSource,
  readCases,
  runGoldenSet,
  trajectoryMatch,
} from '@lugos/evals'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { describe, expect, expectTypeOf, it } from 'vitest'

const search: Tool = {
  name: 'search',
  description: 'Search the help centre.',
  inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
  effect: 'read',
  execute: () => ({ hits: ['refunds-policy'] }),
}

// The agent in production: it searches once, then answers. The scripted model stands in for
// the real one, so the test runs offline.
const helpDesk = (searchQuery: string, answer: string) =>
  defineAgent({
    name: 'help-desk',
    instructions: 'Answer from the help centre only.',
    model: fakeModel([
      [
        { type: 'tool-call', callId: 'c1', name: 'search', input: JSON.stringify(searchQuery) },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
      [
        { type: 'text-delta', delta: answer },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
    ]),
    tools: [search],
    budget: { maxSteps: 3 },
    clock: fixedClock(0),
    ids: sequentialIds('run'),
  })

async function eventsOf(run: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of run) events.push(event)
  return events
}

describe('turn a production run into a regression case', () => {
  it('given a run a reviewer marked as good, when caseFromRun records it and the golden set is saved and replayed, then the replay scores its tool calls against the recorded ones', async () => {
    const input = 'When are refunds paid?'
    const events = await eventsOf(helpDesk('refunds', 'Within 14 days.').run(input))

    // The application keeps the input and the events it logged; the case id is its own.
    const source: RunSource = { id: 'refund-delay', input, events }
    const recorded = caseFromRun(source)

    expectTypeOf(recorded).toEqualTypeOf<RunCase>()
    expectTypeOf(recorded.expected).toEqualTypeOf<Expected>()
    expect(recorded).toEqual({
      id: 'refund-delay',
      input,
      expected: { output: 'Within 14 days.', trajectory: [{ name: 'search', input: 'refunds' }] },
    })

    // Saved next to the code as JSONL, so the golden set is versioned with the application.
    const jsonl = formatCases([recorded])
    const [saved] = readCases(jsonl)
    if (saved === undefined) throw new Error('the saved case is missing')

    // A later version searches differently: the trajectory scorer catches it.
    const replay = (query: string) =>
      runGoldenSet({
        cases: [saved],
        run: () => helpDesk(query, 'Within 14 days.').run(input),
        scorers: [trajectoryMatch({ order: 'same' })],
      })
    expect((await replay('refunds')).scorers.trajectoryMatch?.mean).toBe(1)
    expect((await replay('refund delay')).scorers.trajectoryMatch?.mean).toBe(0)
  })

  it('given a run that did not end with end, when caseFromRun records it, then it throws LugosConfigError naming the stop reason, since a case records a successful run', async () => {
    const tooShort = defineAgent({
      name: 'help-desk',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'c1', name: 'search', input: '"refunds"' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
      ]),
      tools: [search],
      budget: { maxSteps: 1 },
      clock: fixedClock(0),
      ids: sequentialIds('run'),
    })
    const events = await eventsOf(tooShort.run('When are refunds paid?'))

    expect(() => caseFromRun({ id: 'cut-short', input: 'When are refunds paid?', events })).toThrow(
      LugosConfigError,
    )
    expect(() => caseFromRun({ id: 'cut-short', input: 'When are refunds paid?', events })).toThrow(
      'stop reason max_steps',
    )
  })
})

// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Cases from runs (ADR 0014, section 3): FR-EVL1 to FR-EVL5, through the package's entry point.
// Runs come from real agents on scripted models, or from records shaped as the core writes them.
import {
  type AgentEvent,
  defineAgent,
  LugosConfigError,
  type ModelStreamPart,
  type RunInput,
  type RunRecord,
  type Tool,
} from '@lugos/core'
import { fakeModel, fixedClock, seededRandom, sequentialIds } from '@lugos/testing'
import { denyNetwork } from '@lugos/testing/deny-network'
import { afterAll, describe, expect, it } from 'vitest'
import {
  caseFromRun,
  type EvalCase,
  formatCases,
  readCases,
  runGoldenSet,
  trajectoryMatch,
} from '../../src/index.ts'

const network = denyNetwork()
afterAll(() => network.restore())

const finish = (unified: 'stop' | 'tool-calls'): ModelStreamPart => ({
  type: 'finish',
  finishReason: { unified },
  usage: { inputTokens: 10, outputTokens: 5 },
})
const toolCall = (callId: string, name: string, input: string): ModelStreamPart => ({
  type: 'tool-call',
  callId,
  name,
  input,
})

const tool = (name: string): Tool => ({
  name,
  description: `The ${name} tool.`,
  inputSchema: { type: 'object' },
  effect: 'read',
  execute: () => ({ ok: true }),
})
const tools = [tool('search'), tool('fetch'), tool('lookup')]

/** One agent run whose model asks for `calls` in its first step, then answers `answer`. */
function scriptedRun(
  calls: readonly ModelStreamPart[],
  answer: string,
  input: RunInput = 'When are refunds paid?',
): AsyncIterable<AgentEvent> {
  return defineAgent({
    name: 'help-desk',
    instructions: 'Answer from the knowledge base.',
    model: fakeModel([
      [...calls, finish('tool-calls')],
      [{ type: 'text-delta', delta: answer }, finish('stop')],
    ]),
    tools,
    budget: { maxSteps: 3 },
    clock: fixedClock(0),
    ids: sequentialIds('run'),
  }).run(input)
}

async function collect(stream: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of stream) events.push(event)
  return events
}

const searchCall = toolCall('c1', 'search', '{"q":"refunds","limit":3}')
const fetchCall = toolCall('c2', 'fetch', 'doc-7')
const recordedCalls = [searchCall, fetchCall]

describe('FR-EVL1', () => {
  it('FR-EVL1: given a run ended with end, when caseFromRun reads its input, id and events, then the case holds the input, the expected output and the trajectory in call order, a non-JSON input stays raw, and an empty input throws', async () => {
    const events = await collect(scriptedRun(recordedCalls, 'Within 14 days.'))

    const recorded = caseFromRun({ id: 'refunds', input: 'When are refunds paid?', events })

    expect(recorded).toStrictEqual({
      id: 'refunds',
      input: 'When are refunds paid?',
      expected: {
        output: 'Within 14 days.',
        trajectory: [
          { name: 'search', input: { q: 'refunds', limit: 3 } },
          { name: 'fetch', raw: 'doc-7' },
        ],
      },
    })
    expect(() => caseFromRun({ id: 'refunds', input: '', events })).toThrow(LugosConfigError)
  })
})

const system = { role: 'system', content: 'Answer from the knowledge base.' } as const
const user = (text: string) => ({ role: 'user', content: [{ type: 'text', text }] }) as const
const assistantText = (text: string) =>
  ({ role: 'assistant', content: [{ type: 'text', text }] }) as const

/** An ended record as the core writes it for a conversation run with two stored exchanges. */
function conversationRecord(): RunRecord {
  return {
    runId: 'run-3',
    status: 'ended',
    version: 2,
    journal: [],
    end: { stopReason: 'end', output: 'Yes, by bank transfer.' },
    state: {
      version: 1,
      runId: 'run-3',
      agent: 'help-desk',
      step: 2,
      usage: { inputTokens: 40, outputTokens: 12 },
      pendingToolCalls: [],
      toolResults: [],
      approvals: [],
      conversation: { id: 'conv-1', input: 'Can it be a transfer?' },
      messages: [
        system,
        // The two stored exchanges, loaded before the run's own input.
        user('When are refunds paid?'),
        assistantText('Within 14 days.'),
        user('How are they paid?'),
        assistantText('To the original card.'),
        user('Can it be a transfer?'),
        {
          role: 'assistant',
          content: [{ type: 'tool-call', callId: 'c1', name: 'search', input: '{"q":"transfer"}' }],
        },
        {
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              callId: 'c1',
              name: 'search',
              kind: 'value',
              output: { hits: 1 },
            },
          ],
        },
        assistantText('Yes, by bank transfer.'),
      ],
    },
  }
}

describe('FR-EVL2', () => {
  it('FR-EVL2: given an ended durable record of a conversation run with two stored exchanges, when caseFromRun reads it, then the input is the run own, the id defaults to the run id and the system message is never copied', () => {
    const recorded = caseFromRun({ record: conversationRecord() })

    expect(recorded).toStrictEqual({
      id: 'run-3',
      input: 'Can it be a transfer?',
      expected: {
        output: 'Yes, by bank transfer.',
        trajectory: [{ name: 'search', input: { q: 'transfer' } }],
      },
    })
    expect(JSON.stringify(recorded)).not.toContain('knowledge base')
    expect(caseFromRun({ record: conversationRecord(), id: 'transfer' }).id).toBe('transfer')
    // A record with no user text has no input: refused, like the events form (judge finding 6).
    const record = conversationRecord()
    const { conversation: _, ...withoutConversation } = record.state
    const silent = { ...record, state: { ...withoutConversation, messages: [system] } }
    expect(() => caseFromRun({ record: silent })).toThrow(LugosConfigError)
  })
})

describe('FR-EVL3', () => {
  it('FR-EVL3: given events ending in run.error, a record with end.error, a max_steps stop, no run.finished, or a record still running or interrupted, when caseFromRun reads them, then it throws LugosConfigError naming the stop reason or the error code', async () => {
    const input = 'When are refunds paid?'
    const started: AgentEvent = { type: 'run.started', runId: 'r', agent: 'help-desk' }
    const failed: AgentEvent[] = [
      started,
      { type: 'run.error', error: { name: 'LugosError', code: 'model_failed', message: 'down' } },
    ]
    const stopped: AgentEvent[] = [started, { type: 'run.finished', stopReason: 'max_steps' }]
    const ended = conversationRecord()
    const errorEnd: RunRecord = {
      ...ended,
      end: { error: { name: 'LugosError', code: 'store_failed', message: 'lost' } },
    }

    expect(() => caseFromRun({ id: 'a', input, events: failed })).toThrow(/model_failed/)
    expect(() => caseFromRun({ record: errorEnd })).toThrow(/store_failed/)
    expect(() => caseFromRun({ id: 'b', input, events: stopped })).toThrow(/max_steps/)
    expect(() => caseFromRun({ id: 'c', input, events: [started] })).toThrow(LugosConfigError)
    for (const status of ['running', 'interrupted'] as const) {
      expect(() => caseFromRun({ record: { ...ended, status } })).toThrow(LugosConfigError)
    }
  })
})

describe('FR-EVL4', () => {
  it('FR-EVL4: given generated cases, when formatCases writes them and readCases reads them back, then they are deep-equal, and a line whose expected has a bad shape throws naming its line', () => {
    const bad = [
      '{"id":"a","expected":"Within 14 days."}',
      '{"id":"b","expected":{"trajectory":{"name":"search"}}}',
      '{"id":"c","expected":{"trajectory":[{"name":"search"}]}}',
      '{"id":"d","expected":{"trajectory":[{"name":"search","raw":"x","input":1}]}}',
    ]
    for (const line of bad) {
      expect(() => readCases(`\n${line}`)).toThrow(
        'line 2: expected is not { output?, trajectory? }',
      )
    }

    const random = seededRandom(11)
    const words = ['a', 'é', '"quoted"', 'line\nbreak', '', 'x y']
    const json = (depth: number): unknown => {
      const kind = random.int(0, depth > 0 ? 5 : 3)
      if (kind === 0) return random.pick(words)
      if (kind === 1) return random.int(-5, 5) / 2
      if (kind === 2) return random.pick([true, false, null])
      if (kind === 3) return random.pick(words)
      if (kind === 4) return Array.from({ length: random.int(0, 3) }, () => json(depth - 1))
      return Object.fromEntries(
        Array.from({ length: random.int(0, 3) }, (_, index) => [`k${index}`, json(depth - 1)]),
      )
    }
    for (let round = 0; round < 50; round += 1) {
      const cases = Array.from({ length: random.int(0, 4) }, (_, index): EvalCase => {
        const trajectory = Array.from({ length: random.int(0, 3) }, () =>
          random.next() < 0.3
            ? { name: random.pick(words), raw: random.pick(words) }
            : { name: random.pick(words), input: JSON.parse(JSON.stringify(json(2))) },
        )
        const output = JSON.parse(JSON.stringify(json(2)))
        return random.next() < 0.5
          ? { id: `case-${index}`, shouldAbstain: random.next() < 0.5 }
          : { id: `case-${index}`, expected: { output, trajectory } }
      })

      expect(readCases(formatCases(cases))).toStrictEqual(cases)
    }
  })
})

describe('FR-EVL5', () => {
  it('FR-EVL5: given a case built from a recorded run, when it replays through runGoldenSet with a model scripted for the same tool calls, then trajectoryMatch same scores 1, and changing one tool name or one argument scores 0', async () => {
    const recorded = caseFromRun({
      id: 'refunds',
      input: 'When are refunds paid?',
      events: await collect(scriptedRun(recordedCalls, 'Within 14 days.')),
    })
    const replay = (calls: readonly ModelStreamPart[]) =>
      runGoldenSet({
        cases: [recorded],
        run: (testCase) => scriptedRun(calls, 'Within 14 days.', testCase.input),
        scorers: [trajectoryMatch({ order: 'same' })],
      })

    const same = await replay(recordedCalls)
    const renamed = await replay([searchCall, toolCall('c2', 'lookup', 'doc-7')])
    const changed = await replay([toolCall('c1', 'search', '{"q":"refunds","limit":4}'), fetchCall])

    expect(same.results[0]?.scores.trajectoryMatch).toStrictEqual({ score: 1 })
    expect(renamed.results[0]?.scores.trajectoryMatch).toStrictEqual({ score: 0 })
    expect(changed.results[0]?.scores.trajectoryMatch).toStrictEqual({ score: 0 })
  })
})

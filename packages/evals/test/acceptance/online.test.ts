// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Online scoring (ADR 0014, section 9): FR-EVL17 to FR-EVL21, through the package's entry point.
import { type AgentEvent, defineAgent, type ModelStreamPart, type Tool } from '@lugos/core'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { denyNetwork } from '@lugos/testing/deny-network'
import { afterAll, describe, expect, it } from 'vitest'
import {
  defineScorer,
  type Feedback,
  type Scorer,
  type ScorerInput,
  scoredAgent,
} from '../../src/index.ts'

const network = denyNetwork()
afterAll(() => network.restore())

const say = (text: string): ModelStreamPart[] => [
  { type: 'text-delta', delta: text },
  {
    type: 'finish',
    finishReason: { unified: 'stop' },
    usage: { inputTokens: 10, outputTokens: 5 },
  },
]

const helpDesk = (script: readonly ModelStreamPart[][], tools: readonly Tool[] = []) =>
  defineAgent({
    name: 'help-desk',
    model: fakeModel(script),
    tools,
    budget: { maxSteps: 3 },
    clock: fixedClock(0),
    ids: sequentialIds('run-'),
  })

async function consume(run: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of run) events.push(event)
  return events
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
const never = new Promise<never>(() => {})

/** A scorer that records what it receives and scores 1. */
function recording(seen: ScorerInput[]): Scorer {
  return defineScorer({
    name: 'seen',
    score: (input) => {
      seen.push(input)
      return { score: 1 }
    },
  })
}

describe('FR-EVL17', () => {
  it('FR-EVL17: given scoredAgent and the bare agent with the same ids and script, and a scorer that never settles, when a run is consumed, then the events are deep-equal and the stream ends while the scoring is still pending', async () => {
    const bare = await consume(helpDesk([say('Within 14 days.')]).run('When are refunds paid?'))
    const pending = scoredAgent(helpDesk([say('Within 14 days.')]), {
      scorers: [{ name: 'slow', score: () => never }],
      sample: () => true,
      sink: () => {},
      clock: fixedClock(0),
    })

    const scored = await consume(pending.run('When are refunds paid?'))
    let flushed = false
    void pending.flush().then(() => {
      flushed = true
    })
    await tick()

    expect(scored).toStrictEqual(bare)
    expect(flushed).toBe(false)
  })
})

describe('FR-EVL18', () => {
  it('FR-EVL18: given a raw scorer that throws synchronously, a rejecting sink, a throwing sample and a throwing onError, when runs are consumed, then no run fails, no unhandled rejection is observed, onError receives each failure but its own, and flush resolves', async () => {
    const unhandled: unknown[] = []
    const listener = (reason: unknown) => unhandled.push(reason)
    process.on('unhandledRejection', listener)
    const errors: unknown[] = []
    let samples = 0
    try {
      const agent = scoredAgent(helpDesk([say('a'), say('b')]), {
        scorers: [
          {
            name: 'broken',
            score: () => {
              throw new Error('scorer broke')
            },
          },
        ],
        sample: () => {
          samples += 1
          if (samples === 1) throw new Error('sample broke')
          return true
        },
        sink: () => Promise.reject(new Error('sink broke')),
        clock: fixedClock(0),
        onError: (error) => {
          errors.push(error)
          throw new Error('onError broke')
        },
      })

      const first = await agent.run('one').result
      const second = await agent.run('two').result
      await agent.flush()
      await tick()

      expect([first.stopReason, second.stopReason]).toEqual(['end', 'end'])
      expect(errors.map((error) => (error instanceof Error ? error.message : error))).toEqual([
        'sample broke',
        'scorer broke',
        'sink broke',
      ])
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', listener)
    }
  })
})

describe('FR-EVL19', () => {
  it('FR-EVL19: given maxPending 2 and 5 runs whose scorers are blocked, when the runs are consumed, then 3 are dropped and onDrop is called 3 times', async () => {
    const dropped: string[] = []
    const agent = scoredAgent(helpDesk([say('1'), say('2'), say('3'), say('4'), say('5')]), {
      scorers: [{ name: 'blocked', score: () => never }],
      sample: () => true,
      sink: () => {},
      clock: fixedClock(0),
      maxPending: 2,
      onDrop: (runId) => dropped.push(runId),
    })

    for (let index = 0; index < 5; index += 1) await agent.run(`question ${index}`).result

    expect(dropped).toHaveLength(3)
  })
})

describe('FR-EVL20', () => {
  it('FR-EVL20: given sample returning false, when runs are consumed, then nothing is scored and the sink is never called', async () => {
    const seen: ScorerInput[] = []
    let sinks = 0
    const agent = scoredAgent(helpDesk([say('a'), say('b')]), {
      scorers: [recording(seen)],
      sample: () => false,
      sink: () => {
        sinks += 1
      },
      clock: fixedClock(0),
    })

    await agent.run('one').result
    await consume(agent.run('two'))
    await agent.flush()

    expect(seen).toEqual([])
    expect(sinks).toBe(0)
  })
})

describe('FR-EVL21', () => {
  it('FR-EVL21: given runs consumed through result, through an early break, ending in run.error, and a run interrupted then resumed, when scoredAgent scores them, then result and run.error runs are scored, the broken one is not, the interrupted one once when its resume ends, and scorers receive case { id: runId }', async () => {
    const seen: ScorerInput[] = []
    const sunk: Feedback[][] = []
    const options = {
      scorers: [recording(seen)],
      sample: () => true,
      sink: (records: readonly Feedback[]) => {
        sunk.push([...records])
      },
      clock: fixedClock(7),
      link: (runId: string) => ({ responseId: `resp-${runId}` }),
    }

    const viaResult = scoredAgent(helpDesk([say('Within 14 days.')]), options)
    await viaResult.run('When are refunds paid?').result
    const broken = scoredAgent(helpDesk([say('A long answer.')]), options)
    for await (const event of broken.run('Tell me everything.')) {
      if (event.type === 'text.delta') break
    }
    const failing = scoredAgent(
      helpDesk([[{ type: 'error', error: new Error('upstream down'), requestSent: true }]]),
      options,
    )
    await failing.run('Hello?').result
    await Promise.all([viaResult.flush(), broken.flush(), failing.flush()])

    expect(
      seen.map((input) => [input.case, input.result.stopReason ?? input.result.error?.name]),
    ).toEqual([
      [{ id: 'run-1' }, 'end'],
      [{ id: 'run-1' }, expect.any(String)],
    ])
    expect(seen[1]?.events.at(-1)?.type).toBe('run.error')
    expect(sunk[0]).toEqual([
      { runId: 'run-1', name: 'seen', at: 7, value: 1, responseId: 'resp-run-1' },
    ])

    // Iterating the stream and then reading `result` scores the run once (judge finding 1).
    seen.length = 0
    const both = scoredAgent(helpDesk([say('Within 14 days.')]), options)
    const handle = both.run('When are refunds paid?')
    await consume(handle)
    await handle.result
    await both.flush()
    expect(seen).toHaveLength(1)
    const early = scoredAgent(helpDesk([say('Within 14 days.')]), options)
    const read = early.run('When are refunds paid?')
    for await (const event of read) {
      // `result` read during the iteration: breaking then lets the run end, and it is scored once.
      void read.result
      if (event.type === 'text.delta') break
    }
    await early.flush()
    expect(seen).toHaveLength(2)

    seen.length = 0
    const refund: Tool = {
      name: 'refund',
      description: 'Refund an order.',
      inputSchema: { type: 'object' },
      effect: 'write',
      needsApproval: true,
      execute: () => ({ refunded: true }),
    }
    const script = [
      [
        { type: 'tool-call' as const, callId: 'c1', name: 'refund', input: '{"order":"A1"}' },
        { type: 'finish' as const, finishReason: { unified: 'tool-calls' as const } },
      ],
      say('Refunded.'),
    ]
    const approving = scoredAgent(helpDesk(script, [refund]), options)
    const interrupted = await consume(approving.run('Refund order A1.'))
    const pause = interrupted.find((event) => event.type === 'interrupt')
    if (pause?.type !== 'interrupt') throw new Error('the run did not interrupt')
    await approving.flush()
    expect(seen).toEqual([])

    const resumed = scoredAgent(helpDesk(script.slice(1), [refund]), options)
    await resumed.run(undefined, {
      resume: pause.state,
      approvals: { [pause.request.requestId]: { answer: 'approved' } },
    }).result
    await resumed.flush()

    expect(seen.map((input) => [input.case, input.result.stopReason])).toEqual([
      [{ id: 'run-1' }, 'end'],
    ])
  })
})

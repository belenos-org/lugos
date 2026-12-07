// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Generated durable runs whose saves fail or are lost (M16, FR-FU4): the usage events of an
// execution count every model call and tool call it charged, but what a lost save held.
import { describe, expect, it } from 'vitest'
import type { AgentEvent, ModelPort, Save, Tool, Usage } from '../../src/index.ts'
import { defineAgent } from '../../src/index.ts'
import type { SaveAnswer } from '../support/save-port.ts'
import { savePort } from '../support/save-port.ts'
import { fixedClock, sequentialIds } from '../support/scripted-model.ts'
import { seeded } from '../support/seeded.ts'

type Turn = {
  /** The tool the reply calls, or none for a final text answer. */
  readonly tool?: 'read' | 'write'
  readonly usage: Usage
  /** What the tool reports when it runs, if anything. */
  readonly reports?: Usage
}
type Scenario = {
  readonly turns: readonly Turn[]
  /** The save that gets `answer`; the others are answered `ok`. */
  readonly failAt: number
  readonly answer: SaveAnswer
}

function generate(random: ReturnType<typeof seeded>): Scenario {
  const usage = () => ({ inputTokens: random.int(0, 50), outputTokens: random.int(0, 50) })
  const length = random.int(1, 5)
  const turns = Array.from({ length }, (_, at): Turn => {
    if (at === length - 1) return { usage: usage() }
    const tool = random.chance(0.6) ? 'write' : 'read'
    return random.chance(0.7)
      ? { tool, usage: usage(), reports: usage() }
      : { tool, usage: usage() }
  })
  const answers: readonly SaveAnswer[] = ['reject', 'throw', 'lost']
  return { turns, failAt: random.int(0, 4 * length), answer: answers[random.int(0, 2)] ?? 'ok' }
}

/** Runs a scenario; the expected usage is counted from the doubles, not from the core. */
async function runScenario({ turns, failAt, answer }: Scenario) {
  let charged = { inputTokens: 0, outputTokens: 0 }
  const add = (usage: Usage) => {
    charged = {
      inputTokens: charged.inputTokens + usage.inputTokens,
      outputTokens: charged.outputTokens + usage.outputTokens,
    }
  }
  let calls = 0
  let lastReport: Usage | undefined
  const model: ModelPort = {
    id: 'test:generated',
    async *stream() {
      const turn = turns[calls++]
      if (turn === undefined) throw new Error(`unscripted model call ${calls}`)
      add(turn.usage)
      if (turn.tool) {
        yield { type: 'tool-call', callId: `c${calls}`, name: turn.tool, input: '{}' }
      } else yield { type: 'text-delta', delta: 'Done.' }
      const unified = turn.tool ? ('tool-calls' as const) : ('stop' as const)
      yield { type: 'finish', finishReason: { unified }, usage: turn.usage }
    },
  }
  const tool = (effect: 'read' | 'write'): Tool => ({
    name: effect,
    description: 'Works.',
    inputSchema: { type: 'object' },
    effect,
    execute: (_input, ctx) => {
      const reports = turns[calls - 1]?.reports
      lastReport = reports
      if (reports) {
        ctx.reportUsage?.(reports)
        add(reports)
      }
      return 'done'
    },
  })
  const saves: Save[] = []
  const port = savePort({
    answer: (save, index) => {
      saves.push(save)
      return index === failAt ? answer : 'ok'
    },
  })
  const agent = defineAgent({
    name: 'a',
    model,
    tools: [tool('read'), tool('write')],
    budget: { maxSteps: turns.length },
    clock: fixedClock(),
    ids: sequentialIds(),
  })
  const run = agent.run('Go', { durable: port })
  const events: AgentEvent[] = await port.collect(run)
  // A settle save answered lost leaves its tool's usage to the execution that holds the run.
  const fenced = saves[failAt]
  if (answer === 'lost' && fenced?.point === 'settle' && lastReport) {
    charged = {
      inputTokens: charged.inputTokens - lastReport.inputTokens,
      outputTokens: charged.outputTokens - lastReport.outputTokens,
    }
  }
  return { events, result: await run.result, charged, failed: fenced !== undefined }
}

describe('usage of generated runs whose saves fail', () => {
  it('FR-FU4: given 200 durable runs generated from a fixed seed, with read and write tools that report usage, and one save rejected, thrown or answered lost at a generated save point, when each runs, then its usage events sum to every model call and tool call it charged, except a tool usage held behind a lost settle save, and to RunResult.usage', async () => {
    const random = seeded(20261207)
    const ends = new Set<string>()
    for (let index = 0; index < 200; index++) {
      const scenario = generate(random)
      const { events, result, charged, failed } = await runScenario(scenario)
      const label = `case ${index}: ${JSON.stringify(scenario)}`
      const reported = events.reduce(
        (sum, event) =>
          event.type === 'usage'
            ? {
                inputTokens: sum.inputTokens + event.usage.inputTokens,
                outputTokens: sum.outputTokens + event.usage.outputTokens,
              }
            : sum,
        { inputTokens: 0, outputTokens: 0 },
      )
      expect(reported, label).toEqual(charged)
      expect(result.usage, label).toEqual(reported)
      const last = events.at(-1)
      ends.add(last?.type === 'run.error' ? String(last.error.code) : String(last?.type))
      if (!failed) expect(last?.type, label).toBe('run.finished')
    }
    expect([...ends].sort()).toEqual(['lease_lost', 'run.finished', 'run_store_failed'])
  })
})

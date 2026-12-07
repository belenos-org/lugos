// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage held behind a save that fails or is fenced out (M16, ADR 0020 §3 as amended in T2): a
// failed save still reports the usage its execution charged; a lost one leaves it to the
// execution that continues from the record, which charges it once (FR-CTX30).
import { describe, expect, it } from 'vitest'
import type { RunState } from '../../src/domain/run-state.ts'
import { initialRunState } from '../../src/domain/run-state.ts'
import type { LoopInput } from '../../src/domain/transition.ts'
import { transition } from '../../src/domain/transition.ts'
import type { AgentEvent, JournalEntry, Message, Save, Tool, Usage } from '../../src/index.ts'
import { addUsage, defineAgent } from '../../src/index.ts'
import type { SaveAnswer } from '../support/save-port.ts'
import { savePort } from '../support/save-port.ts'
import {
  fixedClock,
  scriptedModel,
  sequentialIds,
  textTurn,
  toolTurn,
} from '../support/scripted-model.ts'

const zeroUsage: Usage = { inputTokens: 0, outputTokens: 0 }
const settings = () => ({ clock: fixedClock(), ids: sequentialIds() })
const usageOf = (events: readonly AgentEvent[]): Usage[] =>
  events.flatMap((event) => (event.type === 'usage' ? [event.usage] : []))
const sum = (usages: readonly Usage[]) => usages.reduce(addUsage, zeroUsage)
const kinds = (events: readonly AgentEvent[]) => events.map((event) => event.type)
const codeOf = (event: AgentEvent | undefined) =>
  event?.type === 'run.error' ? event.error.code : undefined

const toolUsage = { inputTokens: 5, outputTokens: 3 }
const modelUsage = { inputTokens: 10, outputTokens: 5 }

/** A write tool that reports `toolUsage`, then returns. */
const write: Tool = {
  name: 'write',
  description: 'Writes.',
  inputSchema: { type: 'object' },
  effect: 'write',
  execute: (_input, ctx) => {
    ctx.reportUsage?.(toolUsage)
    return 'written'
  },
}

const writer = (turns = [toolTurn([['c1', 'write', '{}']]), textTurn(['Done.'], 20, 7)]) =>
  defineAgent({
    name: 'writer',
    model: scriptedModel(turns),
    tools: [write],
    budget: { maxSteps: 3 },
    ...settings(),
  })

/** Runs the writer durably; the first save that `pick` matches gets `answer`, the others `ok`. */
async function failingAt(pick: (save: Save) => boolean, answer: SaveAnswer) {
  let failed = -1
  const port = savePort({
    answer: (save, index) => {
      if (failed < 0 && pick(save)) failed = index
      return failed === index ? answer : 'ok'
    },
  })
  const run = writer().run('Write.', { durable: port })
  const events = await port.collect(run)
  return { events, result: await run.result, saves: port.saves.map(({ save }) => save) }
}

describe('usage held behind a failed save', () => {
  it('FR-FU4: given a durable run whose write tool reports usage and whose settle save is rejected, throws or is answered lost, when the execution ends, then a failed save gives the held run.started, the held usage in order, then run.error run_store_failed, with no tool result, model call or further save, and the usage events sum to RunResult.usage; a lost save gives run.error lease_lost without the held usage, as before', async () => {
    for (const answer of ['reject', 'throw'] as const) {
      const failed = await failingAt((save) => save.point === 'settle', answer)
      expect(kinds(failed.events), answer).toEqual([
        'run.started',
        'step.started',
        'usage',
        'tool.call',
        'usage',
        'run.error',
      ])
      expect(codeOf(failed.events.at(-1)), answer).toBe('run_store_failed')
      expect(usageOf(failed.events), answer).toEqual([modelUsage, toolUsage])
      expect(failed.result.usage, answer).toEqual(sum(usageOf(failed.events)))
      expect(failed.saves.at(-1)?.point, answer).toBe('settle')
    }

    const lost = await failingAt((save) => save.point === 'settle', 'lost')
    expect(kinds(lost.events)).toEqual([
      'run.started',
      'step.started',
      'usage',
      'tool.call',
      'run.error',
    ])
    expect(codeOf(lost.events.at(-1))).toBe('lease_lost')
    expect(lost.result.usage).toEqual(modelUsage)
  })

  it("FR-FU4: given the transition of a recovery whose created save holds a journaled tool usage and a recovery from the model checkpoint whose created save holds the lost model call's charge, when the save fails, then the usage events it emits sum to what the execution added to its state's usage; when the save is lost, it emits run.started and run.error only", () => {
    const user: Message = { role: 'user', content: [{ type: 'text', text: 'Write.' }] }
    const reply: Message = {
      role: 'assistant',
      content: [{ type: 'tool-call', callId: 'c1', name: 'write', input: '{}' }],
    }
    const spec = { name: 'write', description: 'Writes.', inputSchema: { type: 'object' } }
    const journal: JournalEntry[] = [
      { key: 'r:1:0', outcome: { type: 'returned', value: 'written', usage: toolUsage } },
    ]
    const restored = (messages: Message[], step: number): RunState => ({
      ...initialRunState('writer', messages, { budget: { maxSteps: 3 }, tools: [spec] }),
      step,
      usage: modelUsage,
      journal,
    })
    const start = (point: 'reply' | 'model'): LoopInput => ({
      type: 'start',
      runId: 'r',
      at: 0,
      model: 'm',
      recovering: { point, messageId: 'm2' },
    })
    for (const [state, point] of [
      [restored([user, reply], 1), 'reply'],
      [restored([user], 1), 'model'],
    ] as const) {
      const started = transition(state, start(point))
      expect(
        started.commands.map((command) => command.type),
        point,
      ).toEqual(['save'])
      const failed = transition(started.state, { type: 'store-failed', message: 'down' })
      const events = failed.commands.flatMap((command) =>
        command.type === 'emit' ? [command.event] : [],
      )
      expect(
        events.map((event) => event.type),
        point,
      ).toEqual(['run.started', 'usage', 'run.error'])
      expect(addUsage(state.usage, sum(usageOf(events))), point).toEqual(failed.state.usage)
      expect(failed.state.after, point).toEqual([])

      const lost = transition(started.state, { type: 'lease-lost' })
      expect(
        lost.commands.map((command) => (command.type === 'emit' ? command.event.type : '')),
        point,
      ).toEqual(['run.started', 'run.error'])
    }
  })
})

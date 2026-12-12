// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// What a `beforeTool` hook decides about a tool call at recovery (ADR 0008, section 5, amended on
// 12 December 2026): it is asked again, and its answer may have changed, for example a quota.
import type { AgentEvent, ApprovalAnswer, Decision, ModelStreamPart, SavePort } from '@lugos/core'
import { defineAgent } from '@lugos/core'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { createApprovals, memoryApprovalStore, memoryRunStore } from '../../src/index.ts'
import { movableClock, textTurn } from '../support/runs.ts'

const call: ModelStreamPart[] = [
  { type: 'tool-call', callId: 'c1', name: 'pay', input: '{"n":1}' },
  {
    type: 'finish',
    finishReason: { unified: 'tool-calls' },
    usage: { inputTokens: 1, outputTokens: 1 },
  },
]
const deny: Decision = { kind: 'deny', reason: 'quota' }
const guide: Decision = { kind: 'guide', feedback: 'quota' }
const ask: Decision = { kind: 'interrupt', reason: 'quota' }
const unknown = { code: 'tool_outcome_unknown', message: 'quota' }

/**
 * A run whose first process dies right after its first save at `dies`; a second process recovers
 * it with a hook that now answers `decide`.
 */
async function recovered(
  dies: 'reply' | 'begin' | 'settle',
  decide: () => Decision,
  idempotent = false,
) {
  const clock = movableClock(1_000)
  const store = memoryApprovalStore()
  const runs = { store: memoryRunStore(), ids: sequentialIds('lease-'), leaseMs: 1_000 }
  const desk = createApprovals({ store, clock, runs })
  const ids = sequentialIds('id-')
  const ran: unknown[] = []
  const agent = (first: boolean) =>
    defineAgent({
      name: 'a',
      model: fakeModel(first ? [call, textTurn('ok')] : [textTurn('ok')]),
      middleware: [{ beforeTool: () => (first ? { kind: 'proceed' } : decide()) }],
      tools: [
        {
          name: 'pay',
          description: 'Pays.',
          inputSchema: { type: 'object' },
          effect: 'external',
          ...(idempotent && { idempotent: true }),
          execute: (input) => {
            ran.push(input)
            return 'paid'
          },
        },
      ],
      budget: { maxSteps: 4 },
      clock: fixedClock(0),
      ids,
    })
  const port = desk.durableRun()
  await new Promise<void>((halted) => {
    const mortal: SavePort = {
      journal: port.journal,
      async save(save) {
        const saved = await port.save(save)
        if (save.point !== dies) return saved
        halted()
        return new Promise(() => {})
      },
    }
    void agent(true).run('go', { durable: mortal }).result
  })
  /** One more process, to its end: what the model reads of the call, and the run's error. */
  const process = async () => {
    clock.set(clock.now() + 2_000)
    const ready = await desk.resumeOptions('id-1')
    if (!ready.ready) throw new Error(`not ready: ${JSON.stringify(ready)}`)
    const seen: AgentEvent[] = []
    const { resume, approvals } = ready
    const durable = 'durable' in ready && ready.durable ? { durable: ready.durable } : {}
    for await (const event of agent(false).run(undefined, { resume, approvals, ...durable })) {
      seen.push(event)
    }
    if (seen.some((event) => event.type === 'interrupt')) {
      await desk.record(seen, { assignees: ['u'], ttlMs: 1e9 })
    }
    return {
      results: seen.flatMap((each) => (each.type === 'tool.result' ? [each.result.output] : [])),
      errors: seen.flatMap((each) => (each.type === 'run.error' ? [each.error.message] : [])),
    }
  }
  const question = async () => (await store.pendingFor({ assignee: 'u' }))[0]
  const answer = async (given: ApprovalAnswer) =>
    (await desk.answer((await question())?.requestId ?? '', { ...given, actor: 'u' })).kind
  return { ran, process, question, answer }
}

describe('a beforeTool hook asked again at recovery', () => {
  it('given a call that had begun, idempotent or not, when the hook denies it or answers in its place, then the model reads tool_outcome_unknown with its words and the call does not run', async () => {
    for (const idempotent of [false, true]) {
      for (const decision of [deny, guide]) {
        const { process, ran } = await recovered('begin', () => decision, idempotent)
        const { results } = await process()
        expect({ decision, results, ran }).toEqual({ decision, results: [unknown], ran: [] })
      }
    }
  })

  it('given a call that had begun, idempotent or not, when the hook interrupts, then its question carries outcomeUnknown and takes no edited input, a denial gives tool_outcome_unknown and an approval runs the call once with its input', async () => {
    for (const idempotent of [false, true]) {
      const denied = await recovered('begin', () => ask, idempotent)
      expect(await denied.process()).toEqual({ results: [], errors: [] })
      expect(await denied.question()).toMatchObject({
        requestReason: 'quota',
        input: { n: 1 },
        outcomeUnknown: { key: 'id-1:1:0' },
      })
      expect(await denied.answer({ answer: 'approved', input: { n: 2 } })).toBe('invalid')
      expect(await denied.answer({ answer: 'denied', reason: 'quota' })).toBe('ok')
      expect(await denied.process()).toEqual({ results: [unknown], errors: [] })
      expect(denied.ran).toEqual([])

      const approved = await recovered('begin', () => ask, idempotent)
      await approved.process()
      expect(await approved.answer({ answer: 'approved' })).toBe('ok')
      expect(await approved.process()).toEqual({ results: ['paid'], errors: [] })
      expect(approved.ran).toEqual([{ n: 1 }])
    }
  })

  it('given a call whose outcome was saved, when the hook denies it, answers in its place or interrupts, then the saved outcome is used, with no question and no second run', async () => {
    for (const decision of [deny, guide, ask]) {
      const { process, question, ran } = await recovered('settle', () => decision)
      const { results } = await process()
      const asked = await question()
      expect({ decision, results, asked, ran }).toEqual({
        decision,
        results: ['paid'],
        asked: undefined,
        ran: [{ n: 1 }],
      })
    }
  })

  it('given a call that had not begun, when the hook denies it or a human denies its question, then the model reads denied, as with no crash', async () => {
    const denied = [{ code: 'denied', message: 'quota' }]
    const hook = await recovered('reply', () => deny)
    expect((await hook.process()).results).toEqual(denied)
    const human = await recovered('reply', () => ask)
    await human.process()
    expect((await human.question())?.outcomeUnknown).toBeUndefined()
    await human.answer({ answer: 'denied', reason: 'quota' })
    expect((await human.process()).results).toEqual(denied)
  })

  it('given a call that had begun, when the hook throws, then the run ends with its error: the call does not run and the model reads nothing about it', async () => {
    const { process, ran } = await recovered('begin', () => {
      throw new Error('no quota service')
    })
    expect(await process()).toEqual({ results: [], errors: ['no quota service'] })
    expect(ran).toEqual([])
  })
})

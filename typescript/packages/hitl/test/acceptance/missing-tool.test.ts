// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A tool call whose tool is gone, or refuses its input, in the process that continues the run (ADR
// 0008, section 5, amended on 12 December 2026, `lugos-k8d`): a deployment removed or renamed it.
import type { AgentEvent, Decision, Tool } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { type Call, LEASE, rightsLab, type ToolName } from '../support/rights.ts'

const UNKNOWN = 'tool_outcome_unknown'
/** The results the model reads: value or code, with the message of an error. */
const results = ({ events }: { readonly events: readonly AgentEvent[] }) =>
  events.flatMap((event) => (event.type === 'tool.result' ? [event.result.output] : []))

describe('a tool missing at recovery', () => {
  it('given a call whose tool the recovering process no longer has, when the run recovers, then a saved outcome is used as it is, a begun call reads tool_outcome_unknown with no question, idempotent or not, and a call that had not begun reads unknown_tool; nothing runs again', async () => {
    const message = (tool: ToolName) => `Unknown tool: ${tool}`
    for (const tool of ['free', 'again'] as const) {
      for (const [dies, expected, effects] of [
        ['before begin', { code: 'unknown_tool', message: message(tool) }, 0],
        ['after begin', { code: UNKNOWN, message: message(tool) }, 0],
        ['after effect c1', { code: UNKNOWN, message: message(tool) }, 1],
        ['after settle', `${tool} done`, 1],
      ] as const) {
        const lab = rightsLab({ calls: [['c1', tool]] })
        expect((await lab.start(dies)).end).toBe('killed')
        lab.gone.add(tool)
        const recovered = await lab.resume()
        const what = `${tool}, died ${dies}`
        expect({ what, end: recovered.end, results: results(recovered) }).toEqual({
          what,
          end: 'end',
          results: [expected],
        })
        expect(lab.effects, what).toHaveLength(effects)
      }
    }
  })

  it('given two calls of one reply, one settled and one begun, when the recovering process has the tool of neither, or of the other one only, then each call reads what the journal holds of it, in call order', async () => {
    for (const [gone, read] of [
      [
        ['free', 'again'],
        ['free done', UNKNOWN],
      ],
      [['free'], ['free done', 'again done']],
    ] as const) {
      const lab = rightsLab({
        calls: [
          ['c1', 'free'],
          ['c2', 'again'],
        ],
        parallel: 1,
      })
      await lab.start('before effect c2')
      for (const tool of gone) lab.gone.add(tool)
      expect((await lab.resume()).end).toBe('end')
      expect(lab.read).toEqual([read])
    }
  })

  it('given a beforeTool hook and a missing tool, when the run recovers, then the hook is asked neither about the settled call nor about the begun one: it would judge a tool that does not exist; a call beside it whose tool exists is still asked about', async () => {
    const one: readonly Call[] = [['c1', 'free']]
    const two: readonly Call[] = [...one, ['c2', 'again']]
    for (const [calls, dies, recovers, read] of [
      [one, 'after settle', [], ['free done']],
      [one, 'after begin', [], [UNKNOWN]],
      [two, 'before effect c2', ['c2'], ['free done', 'again done']],
      [two, 'before effect c1', ['c2'], [UNKNOWN, 'again done']],
    ] as const) {
      const asked: string[] = []
      const lab = rightsLab({
        calls,
        parallel: 1,
        beforeTool(callId): Decision {
          asked.push(callId)
          return { kind: 'proceed' }
        },
      })
      await lab.start(dies)
      expect(asked).toEqual(calls.map(([callId]) => callId))
      lab.gone.add('free')
      asked.length = 0
      await lab.resume()
      expect({ asked, read: lab.read }, dies).toEqual({ asked: recovers, read: [read] })
    }
  })

  it('given an approved call whose tool is gone, when the run resumes, then the model reads tool_outcome_unknown when the call may have run: a begun call, an approved retry, an idempotent rerun, an answered form the tool had returned, with or without a run store, after a lapse too; a call that had not begun reads tool_failed, and a saved outcome is used', async () => {
    // The process dies in the first resume, or not at all; a second approval answers the question.
    for (const [tool, durable, dies, again, expected] of [
      ['ticket', true, 'before begin', false, 'tool_failed'],
      ['ticket', true, 'after begin', false, UNKNOWN],
      ['ticket', true, 'after begin', true, UNKNOWN],
      ['pay', true, 'after begin', false, UNKNOWN],
      ['ticket', true, 'after settle', false, 'ticket done'],
      ['ticket', true, undefined, false, 'tool_failed'],
      ['ticket', false, undefined, false, 'tool_failed'],
      ['look', false, undefined, false, 'tool_failed'],
      ['form', true, undefined, false, 'tool_failed'],
      ['form', false, undefined, false, 'tool_failed'],
      ['ask', true, undefined, false, UNKNOWN],
      ['ask', false, undefined, false, UNKNOWN],
    ] as const) {
      for (const lapses of [false, true]) {
        const lab = rightsLab({ calls: [['c1', tool]], durable })
        await lab.start()
        if (dies !== undefined) {
          await lab.answer()
          expect((await lab.resume(dies)).end).toBe('killed')
          if (again) expect((await lab.resume()).end).toBe('interrupted')
        }
        const validUntil = lab.clock.now() + LEASE / 2
        await lab.answer((record) => ({
          answer: 'approved',
          ...(record.elicitation !== undefined && { content: { n: 7 } }),
          ...(lapses && { authorization: { type: 'grant', reference: 'g-1', validUntil } }),
        }))
        lab.gone.add(tool)
        const what = `${tool}, run store: ${durable}, died ${dies}, again: ${again}, ${lapses}`
        expect((await lab.resume()).end, what).toBe('end')
        expect(lab.read, what).toEqual([[expected]])
        expect(lab.effects.length, what).toBe(dies === 'after settle' ? 1 : 0)
      }
    }
  })

  it('given a later deployment whose validation throws, when a call that may have run would start again, then the model reads tool_outcome_unknown and the journal keeps no outcome for it; a call that had not begun reads tool_failed', async () => {
    const validate: NonNullable<Tool['validate']> = {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate() {
          throw new TypeError('no such column')
        },
      },
    }
    for (const [tool, dies, expected] of [
      ['ticket', 'before begin', 'tool_failed'],
      ['ticket', 'after begin', UNKNOWN],
      ['pay', 'after begin', UNKNOWN],
      ['ask', undefined, UNKNOWN],
      ['form', undefined, 'tool_failed'],
    ] as const) {
      const lab = rightsLab({ calls: [['c1', tool]] })
      await lab.start()
      if (dies !== undefined) {
        await lab.answer()
        await lab.resume(dies)
        if (tool === 'ticket' && dies === 'after begin') await lab.resume()
      }
      await lab.answer()
      lab.deployed[tool] = { validate }
      const what = `${tool}, died ${dies}`
      expect((await lab.resume()).end, what).toBe('end')
      expect(lab.read, what).toEqual([[expected]])
      const journal = (await lab.records.load('id-1'))?.journal ?? []
      expect(
        journal.flatMap(({ outcome }) => (outcome ? [outcome] : [])),
        what,
      ).toEqual([])
    }
    const unapproved = rightsLab({ calls: [['c1', 'again']] })
    await unapproved.start('after begin')
    unapproved.deployed.again = { validate }
    await unapproved.resume()
    expect(unapproved.read).toEqual([[UNKNOWN]])
    expect((await unapproved.records.load('id-1'))?.journal).toEqual([{ key: 'id-1:1:0' }])
  })
})

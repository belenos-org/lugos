// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A tool call that runs again after a possible effect, and throws, and one whose tool a later
// deployment declares otherwise (ADR 0008, sections 4 and 5, amended on 12 December 2026,
// `lugos-5is`).
import {
  defineAgent,
  type SerializedRunState,
  type ToolContext,
  type ToolErrorCode,
  toolContent,
  toolError,
} from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { LEASE, rightsLab } from '../support/rights.ts'

const UNKNOWN = 'tool_outcome_unknown'
const USED = { inputTokens: 5, outputTokens: 0 }
const throws = (ctx: ToolContext) => {
  ctx.reportUsage?.(USED)
  throw new Error('key already used')
}
const reports = () => toolError('tool_failed', 'key already used')
const STOP = { type: 'finish', finishReason: { unified: 'stop' } } as const
type Lab = ReturnType<typeof rightsLab>
const outcomes = async ({ records, runId }: Lab) =>
  ((await records.load(runId()))?.journal ?? []).map(({ outcome }) => outcome)

describe('a call that runs again after a possible effect', () => {
  it('given a call that may have run, when its idempotent rerun or its approved retry throws, or reports tool_failed, then the model reads tool_outcome_unknown with the words of the error, and the journal keeps it so, with the usage the tool reported, for the next recovery', async () => {
    for (const [tool, approved, gives, message] of [
      ['again', false, throws, 'Error: key already used'],
      ['again', false, reports, 'key already used'],
      ['pay', true, throws, 'Error: key already used'],
      ['free', false, throws, 'Error: key already used'],
      ['ticket', true, throws, 'Error: key already used'],
      ['ticket', true, reports, 'key already used'],
    ] as const) {
      for (const dies of [undefined, 'after settle']) {
        const lab = rightsLab({ calls: [['c1', tool]] })
        if (approved) {
          await lab.start()
          await lab.answer()
          await lab.resume('after effect c1')
        } else await lab.start('after effect c1')
        if (tool === 'free' || tool === 'ticket') {
          expect((await lab.resume()).end).toBe('interrupted')
          await lab.answer()
        }
        lab.gives[tool] = gives
        const last = await lab.resume(dies)
        const what = `${tool}, ${message}, died ${dies}`
        expect(last.end, what).toBe(dies ? 'killed' : 'end')
        expect(await outcomes(lab), what).toEqual([
          { type: 'coded', code: UNKNOWN, message, ...(gives === throws && { usage: USED }) },
        ])
        if (dies) await lab.resume()
        expect(lab.read, what).toEqual([[UNKNOWN]])
        expect(lab.effects, what).toHaveLength(2)
      }
    }
  })

  it('given a first attempt, or the one that follows an answered form, when it throws, then the model reads tool_failed, also after a crash that follows its settle', async () => {
    for (const [tool, durable, dies] of [
      ['free', true, undefined],
      ['free', true, 'after settle'],
      ['free', false, undefined],
      ['ticket', true, undefined],
      ['ticket', true, 'after settle'],
      ['ticket', false, undefined],
      ['form', true, 'after settle'],
      ['ask', true, undefined],
      ['ask', true, 'after settle'],
      ['ask', false, undefined],
    ] as const) {
      for (const gives of [throws, reports]) {
        const lab = rightsLab({ calls: [['c1', tool]], durable })
        lab.gives[tool] = gives
        const first = await lab.start(tool === 'free' ? dies : undefined)
        if (tool !== 'free') {
          await lab.answer()
          await lab.resume(dies)
        } else if (dies === undefined) expect(first.end).toBe('end')
        if (dies) await lab.resume()
        expect(lab.read, `${tool}, run store: ${durable}, died ${dies}`).toEqual([['tool_failed']])
        expect(lab.effects).toHaveLength(1)
      }
    }
  })
})

describe('a tool that refuses the call it runs again', () => {
  const codes: readonly ToolErrorCode[] = [
    ...(['denied', 'input_invalid', 'unknown_tool', 'tool_not_offered', 'tool_failed'] as const),
    ...(['tool_timeout', 'output_invalid', UNKNOWN] as const),
  ]
  const open: readonly ToolErrorCode[] = ['tool_timeout', 'output_invalid', UNKNOWN]
  const gives = (code: ToolErrorCode) => () => toolError(code, 'said the service')

  it('given a call that may have run, when its idempotent rerun or its approved retry returns a code that says that nothing happened, then the model reads tool_outcome_unknown with the message of the tool, and the journal keeps it so; a code that leaves the outcome open stays', async () => {
    for (const code of codes) {
      for (const tool of ['again', 'free'] as const) {
        const lab = rightsLab({ calls: [['c1', tool]] })
        await lab.start('after effect c1')
        if (tool === 'free') {
          await lab.resume()
          await lab.answer()
        }
        lab.gives[tool] = gives(code)
        await lab.resume()
        const told = open.includes(code) ? code : UNKNOWN
        expect({ tool, code, read: lab.read }).toEqual({ tool, code, read: [[told]] })
        expect(await outcomes(lab)).toEqual([
          { type: 'coded', code: told, message: 'said the service' },
        ])
      }
    }
  })

  it('given a first attempt, or the one that follows an answered form, when the tool returns any code, then the model reads this code', async () => {
    for (const code of codes) {
      for (const tool of ['free', 'form', 'ask'] as const) {
        const lab = rightsLab({ calls: [['c1', tool]] })
        lab.gives[tool] = gives(code)
        await lab.start()
        if (tool !== 'free') {
          await lab.answer()
          await lab.resume()
        }
        expect({ tool, code, read: lab.read }).toEqual({ tool, code, read: [[code]] })
      }
    }
  })
})

describe('an approved retry without a run store', () => {
  it('given a saved question about an unknown outcome, when its run resumes without a run store and the retry throws, then the model still reads tool_outcome_unknown: the question says it', async () => {
    const results: unknown[] = []
    const agent = defineAgent({
      name: 'a',
      model: fakeModel([[{ type: 'text-delta', delta: 'ok' }, STOP]]),
      budget: { maxSteps: 2 },
      tools: [
        {
          name: 'pay',
          description: 'Pays.',
          inputSchema: { type: 'object' },
          effect: 'external',
          execute: throws,
        },
      ],
    })
    const call = { callId: 'c1', name: 'pay', input: '{}' }
    const request = { requestId: 'q1', reason: 'may have run', call, effect: 'external' } as const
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
      pendingToolCalls: [call],
      toolResults: [],
      approvals: [{ ...request, outcomeUnknown: { key: 'r:1:0' } }],
    }
    const approvals = { q1: { answer: 'approved' } } as const
    for await (const event of agent.run(undefined, { resume, approvals })) {
      if (event.type === 'tool.result') results.push(event.result.output)
    }
    expect(results).toEqual([{ code: UNKNOWN, message: 'Error: key already used' }])
  })
})

describe('a tool that a later deployment declares otherwise', () => {
  it('given a call that may have run, when its tool becomes read, then its approved retry saves its begin: after a second crash a human is asked again, and nothing runs twice under one approval', async () => {
    for (const tool of ['free', 'ticket', 'ask'] as const) {
      const lab = rightsLab({ calls: [['c1', tool]] })
      if (tool === 'free') await lab.start('after effect c1')
      else await lab.start()
      if (tool === 'ticket') {
        await lab.answer()
        await lab.resume('after effect c1')
      }
      const before = lab.effects.length
      lab.deployed[tool] = { effect: 'read', needsApproval: false }
      if (tool !== 'ask') expect((await lab.resume()).end).toBe('interrupted')
      await lab.answer()
      expect((await lab.resume('after effect c1')).end, tool).toBe('killed')
      const asked = await lab.resume()
      expect({ tool, end: asked.end, effects: lab.effects.length }).toEqual({
        tool,
        end: 'interrupted',
        effects: before + 1,
      })
      expect(lab.asked(asked)).toMatchObject([{ outcomeUnknown: { key: 'id-1:1:0' } }])
      await lab.answer({ answer: 'denied' })
      await lab.resume()
      expect(lab.read, tool).toEqual([[UNKNOWN]])
    }
  })

  it('given a read tool that asks for an approval or a form, or a tool that became read after it asked and before it began, when its call runs, then no begin is saved: it has no effect to journal', async () => {
    for (const [tool, later] of [
      ['look', false],
      ['form', false],
      ['ask', false],
      ['ticket', true],
      ['form', true],
    ] as const) {
      const lab = rightsLab({ calls: [['c1', tool]] })
      if (!later) lab.deployed[tool] = { effect: 'read' }
      await lab.start()
      await lab.answer()
      lab.deployed[tool] = { effect: 'read' }
      expect((await lab.resume()).end).toBe('end')
      expect(lab.read).toEqual([[`${tool} done`]])
      expect(lab.passed, `${tool}, later: ${later}`).not.toContain('before begin')
    }
  })

  it('given a read tool that becomes write, when the authorization of its call has lapsed, then the new request shows the effect it has now', async () => {
    const lab = rightsLab({ calls: [['c1', 'look']] })
    await lab.start()
    const validUntil = lab.clock.now() + LEASE / 2
    const authorization = { type: 'grant', reference: 'g-1', validUntil } as const
    await lab.answer({ answer: 'approved', authorization })
    lab.deployed.look = { effect: 'write' }
    expect(lab.asked(await lab.resume())).toMatchObject([{ effect: 'write' }])
  })

  it('given a saved outcome, when its tool becomes the end tool, then the outcome is used: the model reads a saved tool content, and a saved value ends the run; content that the end tool itself returned reads tool_failed, also after a crash, and tool_outcome_unknown on an approved retry', async () => {
    const image = { type: 'image', data: 'aGk=', mediaType: 'image/png' } as const
    const content = () => toolContent([image], { ok: true })
    for (const [before, gives, end, read] of [
      [false, content, 'tool_call_missing', [[{ ok: true }]]],
      [false, undefined, 'end', []],
      [true, content, 'tool_call_missing', [['tool_failed']]],
    ] as const) {
      const lab = rightsLab({ calls: [['c1', 'free']] })
      if (gives) lab.gives.free = gives
      if (before) lab.ending.tool = 'free'
      await lab.start('after settle')
      lab.ending.tool = 'free'
      const recovered = await lab.resume()
      expect({ end: recovered.end, read: lab.read }).toEqual({ end, read })
      expect(lab.effects).toHaveLength(1)
    }
    const retried = rightsLab({ calls: [['c1', 'free']] })
    await retried.start('after effect c1')
    retried.ending.tool = 'free'
    retried.gives.free = content
    await retried.resume()
    await retried.answer()
    await retried.resume()
    expect(retried.read).toEqual([[UNKNOWN]])
  })
})

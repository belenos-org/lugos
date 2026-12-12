// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Rights asked again before each start that an approval allows (ADR 0030, section 5, point 3, and
// the cases of section 13): one test for each row. `rights.ts` runs one process after another.
import type { AgentEvent } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { runStatus } from '../../src/index.ts'
import { FORM, LEASE, rightsLab } from '../support/rights.ts'

const UNKNOWN = 'tool_outcome_unknown'
const decisions = ({ events }: { readonly events: readonly AgentEvent[] }) =>
  events.filter((event) => event.type === 'decision')
/** Waits until `ready`, for a second at most: the assertion that follows says what is missing. */
async function until(ready: () => boolean) {
  for (let turn = 0; turn < 200 && !ready(); turn++) await new Promise((go) => setTimeout(go, 5))
}
/** A grant still valid when it is given, and no longer once the next process starts. */
const grant = (now: number) => ({ type: 'grant', reference: 'g-1', validUntil: now + LEASE / 2 })

describe('authorize', () => {
  it('FR-STO17: given an approved call that had its effect before its process was killed, when its right is withdrawn and the run recovers, then a human is asked about the unknown outcome, and a refused retry tells the model tool_outcome_unknown, never denied, with one effect', async () => {
    const lab = rightsLab({ calls: [['c1', 'ticket']] })
    await lab.start()
    await lab.answer()
    expect((await lab.resume('after effect c1')).end).toBe('killed')
    lab.rights.all = 'refuse'

    const recovered = await lab.resume()
    expect(recovered.end).toBe('interrupted')
    expect(lab.asked(recovered)).toMatchObject([{ outcomeUnknown: { key: 'id-1:1:0' } }])
    await lab.answer()
    expect((await lab.resume()).end).toBe('end')
    expect(lab.effects).toHaveLength(1)
    expect(lab.read).toEqual([[UNKNOWN]])
    // The question itself asks for no right: only the starts do.
    expect(lab.checks.map(({ right }) => right)).toEqual(['allow', 'refuse'])
  })
  it('given an allowed start, when the run resumes, then the right is asked once, after the claim, with the validated input, and before the save of the begin, or before the execution of a read tool or of a run without a run store', async () => {
    const lab = rightsLab({ calls: [['c1', 'ticket', { n: 3 }]] })
    const started = await lab.start()
    const [request] = lab.asked(started)
    await lab.answer()
    const from = lab.passed.length
    expect((await lab.resume()).end).toBe('end')
    expect(lab.passed.slice(from, from + 5)).toEqual([
      'after claim',
      'before authorize c1',
      'after authorize c1',
      'before begin',
      'after begin',
    ])
    expect(lab.checks).toEqual([
      {
        right: 'allow',
        request: {
          runId: 'id-1',
          callId: 'c1',
          name: 'ticket',
          input: { n: 3 },
          effect: 'external',
          idempotencyKey: 'id-1:1:0',
          approval: { requestId: request?.requestId },
        },
      },
    ])
    expect(lab.effects).toHaveLength(1)

    for (const [tool, durable] of [
      ['look', true],
      ['look', false],
      ['ticket', false],
    ] as const) {
      const other = rightsLab({ calls: [['c1', tool]], durable })
      await other.start()
      await other.answer()
      const after = other.passed.length
      await other.resume()
      expect(other.passed.slice(after + 1, after + 4)).toEqual([
        'before authorize c1',
        'after authorize c1',
        'before effect c1',
      ])
    }
  })

  it('given a call that never started, when its right is refused, then it does not run and the model reads denied with the reason; the approval stays approved and a decision event names the request', async () => {
    for (const [tool, durable] of [
      ['ticket', true],
      ['ticket', false],
      ['look', true],
      ['look', false],
    ] as const) {
      const lab = rightsLab({ calls: [['c1', tool]], durable })
      const [request] = lab.asked(await lab.start())
      const requestId = request?.requestId ?? ''
      await lab.answer()
      lab.rights.all = 'refuse'
      const resumed = await lab.resume()
      expect({ end: resumed.end, read: lab.read, effects: lab.effects }).toEqual({
        end: 'end',
        read: [['denied']],
        effects: [],
      })
      expect(resumed.events.find((event) => event.type === 'tool.result')).toMatchObject({
        result: { kind: 'denied', output: { code: 'denied', message: 'right withdrawn' } },
      })
      expect((await lab.desk.get(requestId))?.status).toBe('approved')
      const decision = { kind: 'deny', reason: 'right withdrawn' }
      expect(decisions(resumed)).toEqual([
        { type: 'decision', hook: 'authorize', decision, requestId },
      ])
    }
  })

  it('given an idempotent tool that started before a crash, when the run recovers, then its start is checked like any other: refused, the model reads tool_outcome_unknown with no question; allowed, it runs again', async () => {
    for (const right of ['refuse', 'allow'] as const) {
      const lab = rightsLab({ calls: [['c1', 'pay']] })
      await lab.start()
      await lab.answer()
      expect((await lab.resume('after effect c1')).end).toBe('killed')
      lab.rights.all = right
      const recovered = await lab.resume()
      expect(lab.checks.map((check) => check.right)).toEqual(['allow', right])
      expect({ end: recovered.end, asked: lab.asked(recovered) }).toEqual({ end: 'end', asked: [] })
      expect(lab.read).toEqual([[right === 'refuse' ? UNKNOWN : 'pay done']])
      expect(lab.effects).toHaveLength(right === 'refuse' ? 1 : 2)
    }
  })

  it('given a call whose outcome the journal holds, when the run recovers with the right withdrawn, then the outcome is used with no check, and only the other call is checked and refused', async () => {
    const lab = rightsLab({
      calls: [
        ['c1', 'ticket'],
        ['c2', 'ticket'],
      ],
      parallel: 1,
    })
    await lab.start()
    await lab.answer()
    await lab.resume('before authorize c2')
    lab.rights.all = 'refuse'
    await lab.resume()
    expect(lab.checks.map(({ right, request }) => [request.callId, right])).toEqual([
      ['c1', 'allow'],
      ['c2', 'refuse'],
    ])
    expect(lab.read).toEqual([['ticket done', 'denied']])
    expect(lab.effects.map(({ callId }) => callId)).toEqual(['c1'])
  })

  it('given an unknown outcome and no approved retry, when the run recovers, then the question goes to a human with no check, wherever the process died', async () => {
    for (const dies of ['after begin', 'before effect c1', 'before settle']) {
      const lab = rightsLab({ calls: [['c1', 'ticket']] })
      await lab.start()
      await lab.answer()
      expect((await lab.resume(dies)).end).toBe('killed')
      lab.rights.all = 'refuse'
      const recovered = await lab.resume()
      expect({ dies, end: recovered.end, checks: lab.checks.length, read: lab.read }).toEqual({
        dies,
        end: 'interrupted',
        checks: 1,
        read: [],
      })
      await lab.answer({ answer: 'denied' })
      await lab.resume()
      expect({ checks: lab.checks.length, read: lab.read }).toEqual({
        checks: 1,
        read: [[UNKNOWN]],
      })
    }
  })

  it('given a form asked before the start, when it is accepted, then its start is checked: allowed, the tool gets the answer; refused, the model reads denied', async () => {
    for (const right of ['allow', 'refuse'] as const) {
      const lab = rightsLab({ calls: [['c1', 'form']] })
      await lab.start()
      await lab.answer()
      lab.rights.all = right
      await lab.resume()
      expect(lab.checks).toHaveLength(1)
      expect(lab.read).toEqual([[right === 'allow' ? 'form done' : 'denied']])
      expect(lab.effects.map(({ answer }) => answer)).toEqual(right === 'allow' ? [{ n: 7 }] : [])
    }
  })

  it('given a form the tool returned while it ran, when it is accepted, then its next start is checked: allowed, the tool gets the answer and its carry; refused, the model reads tool_outcome_unknown, because the call had begun', async () => {
    for (const right of ['allow', 'refuse'] as const) {
      const lab = rightsLab({ calls: [['c1', 'ask']] })
      await lab.start()
      await lab.answer()
      lab.rights.all = right
      await lab.resume()
      expect(lab.checks).toHaveLength(1)
      expect(lab.read).toEqual([[right === 'allow' ? 'ask done' : UNKNOWN]])
      expect(lab.effects.map(({ answer, carry }) => [answer, carry])).toEqual(
        right === 'allow' ? [[{ n: 7 }, { round: 1 }]] : [],
      )
    }
  })

  it('given a form the tool returned while it ran, when its next start is refused, then the model reads tool_outcome_unknown with or without a run store, after an outage and after a lapsed authorization too, even when the tool asks the very form it asks before it starts; a form asked before the start reads denied', async () => {
    for (const durable of [true, false]) {
      for (const before of ['nothing', 'outage', 'lapse'] as const) {
        for (const [tool, answered, expected] of [
          ['form', 0, 'denied'],
          ['ask', 0, UNKNOWN],
          ['twice', 0, 'denied'],
          ['twice', 1, UNKNOWN],
        ] as const) {
          const lab = rightsLab({ calls: [['c1', tool]], durable })
          await lab.start()
          for (let n = 0; n < answered; n++) {
            await lab.answer()
            await lab.resume()
          }
          const authorization = grant(lab.clock.now())
          const content = { n: 7 }
          await lab.answer({
            answer: 'approved',
            content,
            ...(before === 'lapse' && { authorization }),
          })
          if (before !== 'nothing') {
            lab.rights.all = 'down'
            expect((await lab.resume()).end).toBe('interrupted')
            await lab.answer()
          }
          lab.rights.all = 'refuse'
          const what = `${tool}, ${answered} answered, ${before}, run store: ${durable}`
          expect((await lab.resume()).end, what).toBe('end')
          expect(lab.read, what).toEqual([[expected]])
          expect(lab.effects, what).toEqual([])
        }
      }
    }
  })

  it('given a form the tool returned while it ran, when a human declines it, then the model reads denied, with or without a run store: the tool had stopped to ask', async () => {
    for (const durable of [true, false]) {
      for (const tool of ['ask', 'twice'] as const) {
        const lab = rightsLab({ calls: [['c1', tool]], durable })
        await lab.start()
        if (tool === 'twice') {
          await lab.answer()
          await lab.resume()
        }
        expect(lab.forms).toEqual(['c1'])
        await lab.answer({ answer: 'denied' })
        await lab.resume()
        expect(lab.read).toEqual([['denied']])
      }
    }
  })

  it('given an interrupt of beforeModel, when it is approved, then no right is asked: only the approved call of the same run is checked', async () => {
    let asked = false
    const lab = rightsLab({
      calls: [['c1', 'ticket']],
      beforeModel() {
        if (asked) return { kind: 'proceed' }
        asked = true
        return { kind: 'interrupt', reason: 'look first' }
      },
    })
    await lab.start()
    await lab.answer()
    expect((await lab.resume()).end).toBe('interrupted')
    expect(lab.checks).toEqual([])
    await lab.answer()
    await lab.resume()
    expect(lab.checks.map(({ request }) => request.callId)).toEqual(['c1'])
  })

  it('given a beforeTool hook, when a run resumes or recovers, then the hook decides about the calls no human approved and authorize about the approved ones, never both, and they use the same words', async () => {
    let hook: 'proceed' | 'interrupt' | 'deny' = 'interrupt'
    const asked: string[] = []
    const lab = rightsLab({
      calls: [['c1', 'free']],
      beforeTool(callId) {
        asked.push(callId)
        return hook === 'proceed' ? { kind: hook } : { kind: hook, reason: 'quota' }
      },
    })
    await lab.start()
    await lab.answer()
    hook = 'deny'
    await lab.resume('after effect c1')
    // Approved: the hook has changed its mind, and is not asked; the right is.
    expect({ asked, checks: lab.checks.length }).toEqual({ asked: ['c1'], checks: 1 })
    lab.rights.all = 'refuse'
    await lab.resume()
    await lab.answer()
    await lab.resume()
    expect({ asked, checks: lab.checks.length }).toEqual({ asked: ['c1'], checks: 2 })
    expect(lab.read).toEqual([[UNKNOWN]])

    // Not approved, and begun before the crash: the hook alone decides, with the same words.
    hook = 'proceed'
    const other = rightsLab({
      calls: [['c1', 'again']],
      beforeTool: () => (hook === 'proceed' ? { kind: hook } : { kind: 'deny', reason: 'quota' }),
    })
    await other.start('after effect c1')
    hook = 'deny'
    await other.resume()
    expect({ checks: other.checks, read: other.read }).toEqual({ checks: [], read: [[UNKNOWN]] })
  })

  it('given an authorization that has lapsed, when the run resumes, then nothing starts and a new request asks again with the edited input; its approval runs that input', async () => {
    for (const durable of [true, false]) {
      const lab = rightsLab({ calls: [['c1', 'ticket']], durable })
      const [first] = lab.asked(await lab.start())
      await lab.answer({
        answer: 'approved',
        input: { n: 2 },
        authorization: grant(lab.clock.now()),
      })
      const resumed = await lab.resume()
      const [second] = lab.asked(resumed)
      expect({ end: resumed.end, checks: lab.checks, effects: lab.effects }).toEqual({
        end: 'interrupted',
        checks: [],
        effects: [],
      })
      expect(second?.requestId).not.toBe(first?.requestId)
      expect(second).toMatchObject({ reason: 'the authorization of ticket has lapsed' })
      expect(second?.outcomeUnknown).toBeUndefined()
      const [record] = await lab.desk.queue({ assignee: 'u' })
      expect(record?.input).toEqual({ n: 2 })
      await lab.answer()
      await lab.resume()
      expect(lab.effects.map(({ input }) => input)).toEqual([{ n: 2 }])
    }
  })

  it('given a lapsed authorization on a form, on a call that may have run or on a beforeModel interrupt, when the run resumes, then the new request keeps the form and its carry, the possible effect, or comes from the hook', async () => {
    const form = rightsLab({ calls: [['c1', 'ask']] })
    await form.start()
    const content = { answer: 'approved', content: { n: 7 } } as const
    await form.answer({ ...content, authorization: grant(form.clock.now()) })
    const [again] = form.asked(await form.resume())
    expect(again).toMatchObject({ elicitation: { message: 'Which one?' }, carry: { round: 1 } })
    await form.answer({ answer: 'approved', content: { n: 8 } })
    await form.resume()
    expect(form.effects).toMatchObject([{ answer: { n: 8 }, carry: { round: 1 } }])

    const paid = rightsLab({ calls: [['c1', 'pay']] })
    await paid.start()
    await paid.answer({ answer: 'approved', authorization: grant(paid.clock.now()) })
    // The lease of this process is still valid when its call starts, and the grant too.
    paid.clock.set(paid.clock.now() - LEASE)
    expect((await paid.resume('after effect c1')).end).toBe('killed')
    const [unsure] = paid.asked(await paid.resume())
    expect(unsure).toMatchObject({ outcomeUnknown: { key: 'id-1:1:0' } })
    await paid.answer({ answer: 'denied' })
    await paid.resume()
    expect({ read: paid.read, effects: paid.effects.length }).toEqual({
      read: [[UNKNOWN]],
      effects: 1,
    })

    const hook = rightsLab({
      calls: [['c1', 'free']],
      beforeModel: () => ({ kind: 'interrupt', reason: 'look first' }),
    })
    const [before] = hook.asked(await hook.start())
    await hook.answer({ answer: 'approved', authorization: grant(hook.clock.now()) })
    const refused = await hook.resume()
    expect({ end: refused.end, modelCalls: hook.modelCalls(), effects: hook.effects }).toEqual({
      end: 'interrupted',
      modelCalls: 0,
      effects: [],
    })
    const [after] = hook.asked(refused)
    expect(after).toMatchObject({ reason: 'look first' })
    expect(after?.requestId).not.toBe(before?.requestId)
  })

  it('given an authorization that lapses after the resume, while its call waits behind another one or for a slow authorize, when the call could start, then it is held and nothing runs; the next resume asks again, and the new approval runs it once', async () => {
    for (const tool of ['ticket', 'look'] as const) {
      for (const durable of [true, false]) {
        for (const slow of ['c1', 'c2']) {
          const lab = rightsLab({
            calls: [
              ['c1', tool],
              ['c2', tool],
            ],
            durable,
            parallel: 1,
          })
          await lab.start()
          const validUntil = lab.clock.now() + LEASE + 100
          await lab.answer(({ callId }) => ({
            answer: 'approved',
            ...(callId === 'c2' && {
              authorization: { type: 'grant', reference: 'g-1', validUntil },
            }),
          }))
          lab.rights[slow] = async () => {
            lab.clock.set(validUntil)
            return 'allow'
          }
          const what = `${tool}, run store: ${durable}, slow: ${slow}`
          const held = await lab.resume()
          expect(
            lab.effects.map(({ callId }) => callId),
            what,
          ).toEqual(['c1'])
          const [request] = lab.asked(held)
          expect(lab.asked(held), what).toMatchObject([{ call: { callId: 'c2' }, held: 1 }])
          const reason = `the authorization of ${tool} has lapsed`
          expect(decisions(held), what).toEqual([
            {
              type: 'decision',
              hook: 'authorize',
              decision: { kind: 'interrupt', reason },
              requestId: request?.requestId,
            },
          ])
          lab.rights[slow] = 'allow'
          const again = lab.asked(await lab.resume())
          expect(again, what).toMatchObject([{ call: { callId: 'c2' }, reason }])
          expect(again[0]?.requestId, what).not.toBe(request?.requestId)
          await lab.answer()
          expect((await lab.resume()).end, what).toBe('end')
          expect(
            lab.effects.map(({ callId }) => callId),
            what,
          ).toEqual(['c1', 'c2'])
        }
      }
    }
  })

  it('given a form a running tool returned, when the application rewrites the reason of its request, or a later deployment makes the tool ask a form before it starts or declares it `read`, then a refused start, after an outage and after a lapse too, still reads tool_outcome_unknown', async () => {
    for (const durable of [true, false]) {
      for (const before of ['nothing', 'outage', 'lapse'] as const) {
        for (const [tool, reworded, later] of [
          ['twice', true, {}],
          ['ask', false, { elicitation: () => FORM }],
          ['twice', false, { effect: 'read' }],
          ['ask', false, { effect: 'read' }],
        ] as const) {
          const lab = rightsLab({ calls: [['c1', tool]], durable, reworded })
          await lab.start()
          if (tool === 'twice') {
            await lab.answer()
            await lab.resume()
          }
          lab.deployed[tool] = later
          expect(lab.forms).toEqual(['c1'])
          await lab.answer({
            answer: 'approved',
            content: { n: 7 },
            ...(before === 'lapse' && { authorization: grant(lab.clock.now()) }),
          })
          if (before !== 'nothing') {
            lab.rights.all = 'down'
            expect((await lab.resume()).end).toBe('interrupted')
            await lab.answer()
          }
          lab.rights.all = 'refuse'
          await lab.resume()
          expect(
            lab.read,
            `${tool}, ${before}, ${JSON.stringify(later)}, run store: ${durable}`,
          ).toEqual([[UNKNOWN]])
        }
      }
    }
  })

  it('given a form a running tool returned, when its input no longer passes the validation at the next start, then the model reads tool_outcome_unknown, because the tool had run; input_invalid after a form asked before the start', async () => {
    const issues = [{ message: 'n is too small' }]
    const validate = () => ({ issues })
    for (const durable of [true, false]) {
      for (const [tool, code] of [
        ['ask', UNKNOWN],
        ['form', 'input_invalid'],
      ] as const) {
        const lab = rightsLab({ calls: [['c1', tool]], durable })
        await lab.start()
        await lab.answer()
        lab.deployed[tool] = { validate: { '~standard': { version: 1, vendor: 'test', validate } } }
        await lab.resume()
        expect(lab.read, `${tool}, run store: ${durable}`).toEqual([[code]])
        expect(lab.effects).toEqual([])
      }
    }
  })

  it('given a desk without runs and a held form, when the run is recorded without an asker, then its claim is given up and the next resume runs the call with the stored answer; a form that still waits for its asker is refused as before', async () => {
    const lab = rightsLab({ calls: [['c1', 'form']], durable: false })
    const first = await lab.start()
    const alone = { assignees: ['other'], ttlMs: 1e9 }
    await expect(lab.desk.record(first.events, alone)).rejects.toThrow('recorded with asker')
    await lab.answer()
    lab.rights.all = 'down'
    const held = lab.resume()
    await expect(held).resolves.toMatchObject({ end: 'interrupted' })
    expect((await lab.approvals.loadRun('id-1'))?.claimed).toBe(false)
    lab.rights.all = 'allow'
    expect((await lab.resume()).end).toBe('end')
    expect(lab.effects).toMatchObject([{ answer: { n: 7 } }])
    // A held request whose record is lost is nobody's to answer: it does not go to the assignees.
    const other = rightsLab({ calls: [['c1', 'form']], durable: false })
    const [written] = await other.desk.record((await held).events, alone)
    expect(written?.record.assignees).toEqual([])
  })

  it('given a rights service that is down for one call of two, when the run resumes, then the other call settles and the run is saved as interrupted with the same request, which needs no new answer; the next resume runs the held call once', async () => {
    const lab = rightsLab({
      calls: [
        ['c1', 'ticket'],
        ['c2', 'ticket'],
      ],
    })
    const [first] = lab.asked(await lab.start())
    await lab.answer()
    lab.rights.c1 = 'down'
    const held = await lab.resume()
    const decision = { kind: 'interrupt', reason: 'rights service down' }
    expect(decisions(held)).toEqual([
      { type: 'decision', hook: 'authorize', decision, requestId: first?.requestId },
    ])
    expect(lab.asked(held)).toEqual([{ ...first, held: 1 }])
    expect(await lab.records.load('id-1')).toMatchObject({ status: 'interrupted' })
    expect((await lab.records.load('id-1'))?.lease).toBeUndefined()
    expect(lab.effects.map(({ callId }) => callId)).toEqual(['c2'])
    expect(await lab.answer()).toEqual([])

    lab.rights.c1 = 'allow'
    expect((await lab.resume()).end).toBe('end')
    expect(lab.effects.map(({ callId }) => callId)).toEqual(['c2', 'c1'])
    expect(lab.read).toEqual([['ticket done', 'ticket done']])
  })

  it('given a held call, when the service refuses it, stays down or comes back, then the result is that of a first check: denied if it never started, tool_outcome_unknown if it may have run, one run with the same input, answer and carry otherwise', async () => {
    const down = rightsLab({ calls: [['c1', 'ticket']] })
    await down.start()
    await down.answer({ answer: 'approved', input: { n: 2 } })
    down.rights.all = 'down'
    for (const times of [1, 2, 3]) {
      expect(down.asked(await down.resume())).toMatchObject([{ held: times }])
    }
    down.rights.all = 'allow'
    expect((await down.resume()).end).toBe('end')
    expect(down.checks).toHaveLength(4)
    expect(down.effects.map(({ input }) => input)).toEqual([{ n: 2 }])

    for (const last of ['refuse', 'allow'] as const) {
      const never = rightsLab({ calls: [['c1', 'ticket']] })
      await never.start()
      await never.answer()
      never.rights.all = 'down'
      await never.resume()
      never.rights.all = last
      await never.resume()
      expect(never.read).toEqual([[last === 'allow' ? 'ticket done' : 'denied']])

      const retry = rightsLab({ calls: [['c1', 'ticket']] })
      await retry.start()
      await retry.answer()
      await retry.resume('before effect c1')
      await retry.resume()
      await retry.answer()
      retry.rights.all = 'down'
      expect((await retry.resume()).end).toBe('interrupted')
      retry.rights.all = last
      await retry.resume()
      expect(retry.read).toEqual([[last === 'allow' ? 'ticket done' : UNKNOWN]])
      expect(retry.effects).toHaveLength(last === 'allow' ? 1 : 0)

      const idempotent = rightsLab({ calls: [['c1', 'pay']] })
      await idempotent.start()
      await idempotent.answer()
      await idempotent.resume('before effect c1')
      idempotent.rights.all = 'down'
      expect((await idempotent.resume()).end).toBe('interrupted')
      idempotent.rights.all = last
      await idempotent.resume()
      expect(idempotent.read).toEqual([[last === 'allow' ? 'pay done' : UNKNOWN]])

      const form = rightsLab({ calls: [['c1', 'ask']] })
      await form.start()
      await form.answer()
      form.rights.all = 'down'
      expect((await form.resume()).end).toBe('interrupted')
      form.rights.all = last
      await form.resume()
      expect(form.read).toEqual([[last === 'allow' ? 'ask done' : UNKNOWN]])
      expect(form.effects.map(({ answer, carry }) => [answer, carry])).toEqual(
        last === 'allow' ? [[{ n: 7 }, { round: 1 }]] : [],
      )
    }
  })

  it('given a desk without runs, when a call is held, then recording the run gives up its claim, the effect of the other call is not repeated, and recording it again after a new claim changes nothing', async () => {
    const lab = rightsLab({
      calls: [
        ['c1', 'ticket'],
        ['c2', 'ticket'],
      ],
      durable: false,
    })
    await lab.start()
    await lab.answer()
    lab.rights.c1 = 'down'
    await lab.resume()
    // Held again: the state changes each time, or the desk would see nothing to save.
    const held = await lab.resume()
    expect(held.end).toBe('interrupted')
    expect((await lab.approvals.loadRun('id-1'))?.claimed).toBe(false)
    await lab.resume('after claim')
    await lab.desk.record(held.events, { assignees: ['u'], ttlMs: 1e9 })
    expect((await lab.approvals.loadRun('id-1'))?.claimed).toBe(true)
    expect(lab.effects.map(({ callId }) => callId)).toEqual(['c2'])
  })

  it('given two held calls that settle in reverse order and a third that raises a question, when the run is saved, then each held request keeps its own id and the question has a new one', async () => {
    const lab = rightsLab({
      calls: [
        ['c1', 'ticket'],
        ['c2', 'look'],
        ['c3', 'look'],
      ],
    })
    const before = lab.asked(await lab.start())
    await lab.answer()
    let third = () => {}
    const settled = new Promise<void>((resolve) => {
      third = resolve
    })
    lab.rights.c2 = async () => {
      await settled
      await new Promise((resolve) => setTimeout(resolve, 5))
      return 'down'
    }
    lab.rights.c3 = async () => {
      third()
      return 'down'
    }
    await lab.resume('after effect c1')
    const after = lab.asked(await lab.resume())
    const idOf = (requests: typeof before, callId: string) =>
      requests.find(({ call }) => call?.callId === callId)?.requestId
    for (const callId of ['c2', 'c3']) expect(idOf(after, callId)).toBe(idOf(before, callId))
    expect(after.map(({ call }) => call?.callId)).toEqual(['c2', 'c3', 'c1'])
    expect(before.map(({ requestId }) => requestId)).not.toContain(idOf(after, 'c1'))
    expect(await lab.answer()).toEqual(['ok'])
  })

  it('given a held run, when its status is read, then it is stranded, a run to resume and not an input to ask for, unless another request waits for a human', async () => {
    const lab = rightsLab({
      calls: [
        ['c1', 'ticket'],
        ['c2', 'look'],
      ],
    })
    await lab.start()
    const kind = async () => {
      const record = await lab.records.load('id-1')
      return record && runStatus(record, lab.clock.now()).kind
    }
    expect(await kind()).toBe('interrupted')
    await lab.answer()
    lab.rights.c2 = 'down'
    await lab.resume('after effect c1')
    // The ticket may have run, so a human is asked; the other call is held.
    expect((await lab.resume()).end).toBe('interrupted')
    expect(await kind()).toBe('interrupted')
    await lab.answer()
    await lab.resume()
    expect(await kind()).toBe('stranded')
  })

  it('given a rights service that never answers or gives no decision, when the time limit ends, then the call is held; a late answer starts nothing', async () => {
    const lab = rightsLab({ calls: [['c1', 'ticket']], timeoutMs: 20 })
    await lab.start()
    await lab.answer()
    lab.rights.all = 'hang'
    const held = await lab.resume()
    expect(held.end).toBe('interrupted')
    expect(decisions(held)).toMatchObject([
      { decision: { kind: 'interrupt', reason: 'authorize gave no answer within 20 ms' } },
    ])
    let answer = () => {}
    const late = new Promise<'allow'>((resolve) => {
      answer = () => resolve('allow')
    })
    lab.rights.all = () => late
    await lab.resume()
    answer()
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(lab.effects).toEqual([])
    lab.rights.all = 'odd'
    expect(decisions(await lab.resume())).toMatchObject([
      { decision: { kind: 'interrupt', reason: 'authorize gave no decision' } },
    ])
    lab.rights.all = 'allow'
    expect((await lab.resume()).end).toBe('end')
    expect(lab.effects).toHaveLength(1)
  })

  it('given a check that outlives its lease, when another process takes the run, then the late one loses it before any effect; and a signal that fires during the check ends the run as aborted', async () => {
    const lab = rightsLab({ calls: [['c1', 'ticket']] })
    await lab.start()
    await lab.answer()
    let allow = () => {}
    const slow = new Promise<'allow'>((resolve) => {
      allow = () => resolve('allow')
    })
    lab.rights.all = () => slow
    const first = lab.resume()
    await until(() => lab.passed.at(-1) === 'before authorize c1')
    expect(lab.passed.at(-1)).toBe('before authorize c1')
    lab.rights.all = 'allow'
    expect((await lab.resume()).end).toBe('end')
    allow()
    expect((await first).end).toBe('lease_lost')
    expect(lab.effects).toHaveLength(1)

    const stop = new AbortController()
    const aborted = rightsLab({ calls: [['c1', 'ticket']], signal: stop.signal })
    await aborted.start()
    await aborted.answer()
    aborted.rights.all = 'hang'
    const run = aborted.resume()
    await until(() => aborted.checks.length > 0)
    stop.abort()
    expect((await run).end).toBe('aborted')
    expect(aborted.effects).toEqual([])
  })

  it('given a held run, when two processes resume it together, then one wins and the call runs once', async () => {
    const lab = rightsLab({ calls: [['c1', 'ticket']] })
    await lab.start()
    await lab.answer()
    lab.rights.all = 'down'
    await lab.resume()
    lab.rights.all = 'allow'
    const ends = await Promise.all([lab.resume(), lab.resume()])
    expect(ends.map(({ end }) => end).sort()).toEqual(['claimed', 'end'])
    expect({ effects: lab.effects.length, checks: lab.checks.length }).toEqual({
      effects: 1,
      checks: 2,
    })
  })
})

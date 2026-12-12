// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// What a question about a tool call keeps when the call runs again (ADR 0008, section 4, amended on
// 12 December 2026): the input a human edited, and that an earlier attempt may have run. Each run
// goes from process to process through the desk, over the same stores.
import type { AgentEvent, ApprovalAnswer, ModelStreamPart, SavePort, Tool } from '@lugos/core'
import { defineAgent, LugosConfigError, toolElicitation } from '@lugos/core'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { createApprovals, memoryApprovalStore, memoryRunStore } from '../../src/index.ts'
import { movableClock, textTurn } from '../support/runs.ts'

const form = {
  message: 'Sure?',
  requestedSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] },
}
const call = (callId: string): ModelStreamPart[] => [
  { type: 'tool-call', callId, name: 'pay', input: '{"n":1}' },
  {
    type: 'finish',
    finishReason: { unified: 'tool-calls' },
    usage: { inputTokens: 1, outputTokens: 1 },
  },
]

/** One run of one `pay` tool, resumed process after process over the same stores. */
function lab(options: {
  durable?: boolean
  idempotent?: boolean
  /** How many of the first attempts return a form. */
  asks?: number
  gated?: boolean
  callId?: string
}) {
  const clock = movableClock(1_000)
  const store = memoryApprovalStore()
  const leases = sequentialIds('lease-')
  const runs = { store: memoryRunStore(), ids: leases, leaseMs: 1_000 }
  const desk = createApprovals({ store, clock, runs })
  const plain = createApprovals({ store, clock })
  const ids = sequentialIds('id-')
  const ran: unknown[] = []
  const results: unknown[] = []
  let runId = ''
  let first = true
  /** One process: it starts or resumes the run, and dies after its `begin` when `dies`. */
  const process = async (dies = false) => {
    let halt = () => {}
    const halted = new Promise<void>((resolve) => {
      halt = resolve
    })
    const mortal = (port: SavePort): SavePort => ({
      journal: port.journal,
      async save(save) {
        const saved = await port.save(save)
        if (!dies || save.point !== 'begin') return saved
        halt()
        return new Promise(() => {})
      },
    })
    const pay: Tool = {
      name: 'pay',
      description: 'Pays.',
      inputSchema: { type: 'object' },
      effect: 'external',
      needsApproval: options.gated !== false,
      ...(options.idempotent && { idempotent: true }),
      execute: (input) => {
        ran.push(input)
        return ran.length <= (options.asks ?? 0) ? toolElicitation(form) : 'paid'
      },
    }
    const agent = defineAgent({
      name: 'a',
      model: fakeModel(first ? [call(options.callId ?? 'c1'), textTurn('ok')] : [textTurn('ok')]),
      tools: [pay],
      budget: { maxSteps: 4 },
      clock: fixedClock(0),
      ids,
    })
    let events: AsyncIterable<AgentEvent>
    if (first) {
      first = false
      events = agent.run('go', {
        ...(options.durable !== false && { durable: mortal(desk.durableRun()) }),
      })
    } else {
      clock.set(clock.now() + 2_000)
      const ready = await (options.durable === false ? plain : desk).resumeOptions(runId)
      if (!ready.ready) throw new Error(`not ready: ${JSON.stringify(ready)}`)
      const durable = 'durable' in ready && ready.durable ? { durable: mortal(ready.durable) } : {}
      events = agent.run(undefined, {
        resume: ready.resume,
        approvals: ready.approvals,
        ...durable,
      })
    }
    const work = (async () => {
      const seen: AgentEvent[] = []
      for await (const event of events) {
        if (event.type === 'run.started') runId = event.runId
        if (event.type === 'tool.result') results.push(event.result.output)
        seen.push(event)
      }
      if (seen.some((event) => event.type === 'interrupt')) {
        await (options.durable === false ? plain : desk).record(seen, {
          assignees: ['u'],
          asker: 'u',
          ttlMs: 1e9,
        })
      }
    })()
    await Promise.race([work, halted])
  }
  const question = async () => (await store.pendingFor({ assignee: 'u' }))[0]
  const answer = async (given: ApprovalAnswer) => {
    const asked = await question()
    expect(await desk.answer(asked?.requestId ?? '', { ...given, actor: 'u' })).toMatchObject({
      kind: 'ok',
    })
  }
  return { process, answer, question, ran, results }
}
const edit: ApprovalAnswer = { answer: 'approved', input: { n: 2 } }
const approved: ApprovalAnswer = { answer: 'approved' }
const filled: ApprovalAnswer = { answer: 'approved', content: { ok: true } }
const declined: ApprovalAnswer = { answer: 'denied', action: 'decline' }

describe('an edited input', () => {
  it('given a call approved with an edited input, when the process dies after the begin, once then twice, and each question about its unknown outcome is approved, then every question shows the edited input and the call runs with it, once', async () => {
    const seen: unknown[] = []
    for (const crashes of [1, 2]) {
      const { process, answer, question, ran, results } = lab({})
      await process()
      await answer(edit)
      for (let n = 0; n < crashes; n++) {
        await process(true)
        await process()
        seen.push({ asked: (await question())?.input })
        await answer(approved)
      }
      await process()
      seen.push({ ran, results })
    }
    const end = { ran: [{ n: 2 }], results: [{ editedInput: { n: 2 }, output: 'paid' }] }
    const asked = { asked: { n: 2 } }
    expect(seen).toEqual([asked, end, asked, asked, end])
  })

  it('given an idempotent call approved with an edited input, when the process dies after the begin, then the recovery runs it again with the edited input', async () => {
    const { process, answer, ran } = lab({ idempotent: true })
    await process()
    await answer(edit)
    await process(true)
    await process()
    expect(ran).toEqual([{ n: 2 }])
  })

  it('given a call approved with an edited input that returns a form, with and without runs, when the form is answered, then the form shows the edited input and the call runs again with it', async () => {
    const seen: unknown[] = []
    for (const durable of [true, false]) {
      const { process, answer, question, ran } = lab({ durable, asks: 1 })
      await process()
      await answer(edit)
      await process()
      const asked = (await question())?.input
      await answer(filled)
      await process()
      seen.push({ durable, asked, ran })
    }
    const all = { asked: { n: 2 }, ran: [{ n: 2 }, { n: 2 }] }
    expect(seen).toEqual([
      { durable: true, ...all },
      { durable: false, ...all },
    ])
  })

  it('given a tool call id that names a member of every object, when its call runs, edited or not, the process dies after the begin and the question is approved, then the question shows the input of the call and the call runs with it, once', async () => {
    for (const callId of ['__proto__', 'constructor']) {
      for (const gated of [true, false]) {
        const { process, answer, question, ran } = lab({ callId, gated })
        if (gated) {
          await process()
          await answer(edit)
        }
        await process(true)
        await process()
        const asked = (await question())?.input
        await answer(approved)
        await process()
        const input = { n: gated ? 2 : 1 }
        expect({ callId, asked, ran }).toEqual({ callId, asked: input, ran: [input] })
      }
    }
  })

  it('given a question whose input is no JSON, when the run is resumed, then the resume is refused with LugosConfigError before anything runs', async () => {
    const ran: unknown[] = []
    const agent = defineAgent({
      name: 'a',
      model: fakeModel([call('c1')]),
      tools: [
        {
          name: 'pay',
          description: 'Pays.',
          inputSchema: { type: 'object' },
          effect: 'external',
          needsApproval: true,
          execute: (input) => ran.push(input),
        },
      ],
      budget: { maxSteps: 4 },
      clock: fixedClock(0),
      ids: sequentialIds('id-'),
    })
    const { state } = await agent.run('go').result
    const [request] = state?.approvals ?? []
    if (!state || !request?.call) throw new Error('the run asks about its call')
    const broken = { ...request, call: { ...request.call, input: '{"n":' } }
    const resume = { ...state, approvals: [broken] }
    const approvals = { [request.requestId]: approved }
    const refused = await agent.run(undefined, { resume, approvals }).result.catch((e) => e)
    expect(refused).toBeInstanceOf(LugosConfigError)
    expect(ran).toEqual([])
  })
})

describe('a possible earlier effect', () => {
  it('given a call that may have run and runs again, after an approved question or because it is idempotent, when it returns a form and the human declines it, then the model reads tool_outcome_unknown', async () => {
    const seen: unknown[] = []
    for (const idempotent of [false, true]) {
      const { process, answer, results } = lab({ idempotent, asks: 1, gated: false })
      await process(true)
      await process()
      if (!idempotent) {
        await answer(approved)
        await process()
      }
      await answer(declined)
      await process()
      seen.push(results)
    }
    const unknown = [{ code: 'tool_outcome_unknown', message: 'declined' }]
    expect(seen).toEqual([unknown, unknown])
  })

  it('given an idempotent call whose form was answered, when its rerun dies, then its recovery, and the next attempt returns a form that the human declines, then the model reads tool_outcome_unknown', async () => {
    const seen: unknown[] = []
    for (const crashes of [1, 2, 3]) {
      const { process, answer, results } = lab({ idempotent: true, asks: 2, gated: false })
      await process()
      await answer(filled)
      for (let n = 0; n < crashes; n++) await process(true)
      await process()
      await answer(declined)
      await process()
      seen.push(results)
    }
    const unknown = [{ code: 'tool_outcome_unknown', message: 'declined' }]
    expect(seen).toEqual([unknown, unknown, unknown])
  })

  it('given the same form, when the human fills it in, then the call runs again with the answer', async () => {
    const { process, answer, question, ran, results } = lab({ asks: 1, gated: false })
    await process(true)
    await process()
    await answer(approved)
    await process()
    const asked = await question()
    expect(asked?.elicitation).toEqual(form)
    expect(asked?.outcomeUnknown).toEqual({ key: 'id-1:1:0' })
    await answer(filled)
    await process()
    expect(ran).toEqual([{ n: 1 }, { n: 1 }])
    expect(results).toEqual(['paid'])
  })

  it('given a call that returned a form with no crash, once or twice, when the human declines the last form, then the model reads denied', async () => {
    const seen: unknown[] = []
    for (const forms of [1, 2]) {
      const { process, answer, results } = lab({ asks: forms, gated: false })
      await process()
      for (let n = 1; n < forms; n++) {
        await answer(filled)
        await process()
      }
      await answer(declined)
      await process()
      seen.push(results)
    }
    const denied = [{ code: 'denied', message: 'declined' }]
    expect(seen).toEqual([denied, denied])
  })
})

// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A returned ask (ADR 0010, section 4): a tool asks the user by returning `toolElicitation`; the
// resume calls it again with the answer and its carry, and the attempt rule covers each round.
import { describe, expect, it } from 'vitest'
import type {
  AgentEvent,
  Approvals,
  Elicitation,
  JsonValue,
  Middleware,
  ModelRequest,
  ModelStreamPart,
  SerializedRunState,
  Tool,
} from '../../src/index.ts'
import { defineAgent, toolElicitation } from '../../src/index.ts'
import type { SaveAnswer } from '../support/save-port.ts'
import { savePort } from '../support/save-port.ts'
import {
  deferred,
  fixedClock,
  scriptedModel,
  sequentialIds,
  textTurn,
  toolTurn,
} from '../support/scripted-model.ts'

type Turns = readonly (readonly ModelStreamPart[])[]
type Execution = {
  readonly name: string
  readonly callId: string
  readonly idempotencyKey: string
  readonly answer: JsonValue | undefined
  readonly carry: JsonValue | undefined
}

const dateForm: Elicitation = {
  message: 'Which date?',
  requestedSchema: { type: 'object', properties: { date: { type: 'string' } } },
}
const okForm: Elicitation = {
  message: 'Confirm?',
  requestedSchema: { type: 'object', properties: { ok: { type: 'boolean' } } },
}
const carry = { requestState: 'opaque-1', round: 1 }
/** The plain object `echo` returns: a value result, not an ask. */
const echoed = {
  callId: 'c3',
  name: 'echo',
  kind: 'value',
  output: { elicitation: dateForm, carry },
}

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = []
  for await (const event of events) seen.push(event)
  return seen
}

const interruptsOf = (events: readonly AgentEvent[]) =>
  events.flatMap((event) => (event.type === 'interrupt' ? [event] : []))
const resultsOf = (events: readonly AgentEvent[]) =>
  events.flatMap((event) => (event.type === 'tool.result' ? [event.result] : []))
const toolMessageOf = (request: ModelRequest | undefined) =>
  JSON.stringify(request?.messages.filter((message) => message.role === 'tool'))

/** A field of a JSON object, or undefined. */
function field(value: JsonValue | undefined, key: string): JsonValue | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  return new Map(Object.entries(value)).get(key)
}

/**
 * `book` asks with a carry, then returns V; `confirm` asks without one; `echo` returns a plain
 * object with an ask's keys. `afterTool` logs the tool calls it is consulted for.
 */
function asker(turns: Turns, executions: Execution[] = []) {
  const consulted: string[] = []
  const tool = (name: string, run: Tool['execute']): Tool => ({
    name,
    description: `The ${name} tool.`,
    inputSchema: { type: 'object' },
    effect: name === 'book' ? 'external' : 'read',
    execute: (input, ctx) => {
      const { callId, idempotencyKey, answer, carry } = ctx
      executions.push({ name, callId, idempotencyKey, answer, carry })
      return run(input, ctx)
    },
  })
  const middleware: Middleware = {
    afterTool: (_ctx, call) => {
      consulted.push(call.name)
      return { kind: 'proceed' }
    },
  }
  const model = scriptedModel(turns)
  const agent = defineAgent({
    name: 'asker',
    model,
    tools: [
      tool('book', (_, ctx) =>
        ctx.answer === undefined
          ? toolElicitation(dateForm, carry)
          : { booked: ctx.answer, carry: ctx.carry ?? null },
      ),
      tool('confirm', (_, ctx) =>
        ctx.answer === undefined ? toolElicitation(okForm) : { confirmed: ctx.answer },
      ),
      tool('echo', () => ({ elicitation: dateForm, carry })),
    ],
    middleware: [middleware],
    budget: { maxSteps: 3 },
    clock: fixedClock(),
    ids: sequentialIds(),
  })
  return { agent, model, consulted, executions }
}

const askTurn = toolTurn([
  ['c1', 'book', '{}'],
  ['c2', 'confirm', '{}'],
  ['c3', 'echo', '{}'],
])

/** The run of FR-MI1, interrupted by the two asks; its state after a JSON round trip. */
async function asked() {
  const executions: Execution[] = []
  const first = asker([askTurn], executions)
  const events = await collect(first.agent.run('Book it.'))
  const [interrupt] = interruptsOf(events)
  if (interrupt === undefined) throw new Error('the asks did not interrupt the run')
  const state: SerializedRunState = JSON.parse(JSON.stringify(interrupt.state))
  const ids = (name: string) =>
    state.approvals.find((request) => request.call?.name === name)?.requestId ?? ''
  return { first, events, state, executions, book: ids('book'), confirm: ids('confirm') }
}

/** A durable `publish` (write) tool that asks twice, keeping the first answer in its carry. */
function publisher(turns: Turns, executions: Execution[], log: string[] = []) {
  const publish: Tool = {
    name: 'publish',
    description: 'Publishes.',
    inputSchema: { type: 'object' },
    effect: 'write',
    execute: (_, ctx) => {
      const { callId, idempotencyKey, answer, carry } = ctx
      executions.push({ name: 'publish', callId, idempotencyKey, answer, carry })
      log.push('execute')
      const round = field(carry, 'round')
      if (round === undefined) return toolElicitation(dateForm, { round: 1 })
      if (round === 1) return toolElicitation(okForm, { round: 2, first: answer ?? null })
      return { date: field(carry, 'first') ?? null, ok: answer ?? null }
    },
  }
  const agent = defineAgent({
    name: 'publisher',
    model: scriptedModel(turns),
    tools: [publish],
    budget: { maxSteps: 3 },
    clock: fixedClock(),
    ids: sequentialIds(),
  })
  return { agent }
}

const publishTurn = toolTurn([['c1', 'publish', '{}']])
const date = { date: '2026-12-24' }
const ok = { ok: true }

/** A durable run of `publisher` that asks round 1: its interrupt state and request id. */
async function roundOne(executions: Execution[], log: string[] = []) {
  const port = savePort({ log })
  const events = await port.collect(
    publisher([publishTurn], executions, log).agent.run('Publish.', { durable: port }),
  )
  const [ask] = interruptsOf(events)
  if (ask === undefined) throw new Error('round 1 did not interrupt the run')
  const state: SerializedRunState = JSON.parse(JSON.stringify(ask.state))
  return { port, events, state, requestId: ask.request.requestId, key: `${state.runId}:1:0` }
}

describe('a returned ask', () => {
  it('FR-MI1: given a tool whose execute returns toolElicitation(e, carry) the first time and a value V built from ctx.answer and ctx.carry the second, a tool that asks with toolElicitation(e) and no carry, and a plain object with the same keys returned by another tool, when the run calls each, then is resumed approved with content after a JSON round trip of the interrupt state, then the first run ends interrupted with one request holding elicitation e, carry, the call and the effect, afterTool not consulted for the ask; the resume runs execute once more with the same callId and idempotencyKey, ctx.answer equal to content and ctx.carry equal to carry, and the model next request holds V; the carry-less ask is re-run the same way with ctx.carry undefined; the plain object is a value result, not an ask', async () => {
    const { first, events, state, executions, book, confirm } = await asked()
    expect(events.at(-1)).toEqual({ type: 'run.finished', stopReason: 'interrupted' })
    expect(state.approvals).toEqual([
      {
        requestId: book,
        reason: expect.any(String),
        call: { callId: 'c1', name: 'book', input: '{}' },
        effect: 'external',
        elicitation: dateForm,
        carry,
      },
      {
        requestId: confirm,
        reason: expect.any(String),
        call: { callId: 'c2', name: 'confirm', input: '{}' },
        effect: 'read',
        elicitation: okForm,
      },
    ])
    expect(first.consulted).toEqual(['echo'])
    const [booked, confirmed] = executions
    expect(executions.map((each) => each.name)).toEqual(['book', 'confirm', 'echo'])

    const content = { date: '2026-12-24' }
    const approvals: Approvals = {
      [book]: { answer: 'approved', content },
      [confirm]: { answer: 'approved', content: ok },
    }
    const again: Execution[] = []
    const resumed = asker([textTurn(['Booked.'])], again)
    const done = await collect(resumed.agent.run(undefined, { resume: state, approvals }))
    expect(done.at(-1)).toMatchObject({ type: 'run.finished', stopReason: 'end' })
    expect(again).toEqual([
      { ...booked, answer: content, carry },
      { ...confirmed, answer: ok, carry: undefined },
    ])
    expect(again[0]?.idempotencyKey).toBe(booked?.idempotencyKey)
    const sent = toolMessageOf(resumed.model.requests[0])
    expect(sent).toContain(JSON.stringify({ booked: content, carry }))
    expect(sent).toContain(JSON.stringify({ confirmed: ok }))
    expect(resultsOf(done)[2]).toEqual(echoed)
  })

  it('FR-MI2: given the interrupt of FR-MI1, when it is resumed denied with a reason and action decline, then execute is not called again, the model receives a denied result with the reason and the run continues', async () => {
    const { state, book, confirm } = await asked()
    const reason = 'Not this week.'
    const approvals: Approvals = {
      [book]: { answer: 'denied', reason, action: 'decline' },
      [confirm]: { answer: 'denied', reason, action: 'decline' },
    }
    const again: Execution[] = []
    const resumed = asker([textTurn(['Not booked.'])], again)
    const done = await collect(resumed.agent.run(undefined, { resume: state, approvals }))
    expect(again).toEqual([])
    const sent = toolMessageOf(resumed.model.requests[0])
    expect(sent).toContain(JSON.stringify({ code: 'denied', message: reason }))
    expect(resultsOf(done)).toEqual([
      { callId: 'c1', name: 'book', kind: 'denied', output: { code: 'denied', message: reason } },
      {
        callId: 'c2',
        name: 'confirm',
        kind: 'denied',
        output: { code: 'denied', message: reason },
      },
      echoed,
    ])
    expect(done.at(-1)).toEqual({ type: 'run.finished', stopReason: 'end', output: 'Not booked.' })
  })

  it("FR-MI3: given a durable run whose write tool asks through toolElicitation (round 1), then again (round 2), then returns V, when it runs, is resumed approved, then resumed approved again, then each execution is preceded by a begin save for the same key; the first carries no attempt, the second the round-1 requestId, the third the round-2 requestId; no ask produces a settle save; no unknown-outcome request is raised; the last execution's settle holds V", async () => {
    const executions: Execution[] = []
    const logOne: string[] = []
    const logTwo: string[] = []
    const logThree: string[] = []
    const one = await roundOne(executions, logOne)

    const twoPort = savePort({ log: logTwo, journal: [{ key: one.key }] })
    const twoEvents = await twoPort.collect(
      publisher([], executions, logTwo).agent.run(undefined, {
        resume: one.state,
        approvals: { [one.requestId]: { answer: 'approved', content: date } },
        durable: twoPort,
      }),
    )
    const [twoAsk] = interruptsOf(twoEvents)
    if (twoAsk === undefined) throw new Error('round 2 did not interrupt the run')
    const two: SerializedRunState = JSON.parse(JSON.stringify(twoAsk.state))
    const twoId = twoAsk.request.requestId

    const threePort = savePort({
      log: logThree,
      journal: [{ key: one.key, attempt: one.requestId }],
    })
    const threeEvents = await threePort.collect(
      publisher([textTurn(['Published.'])], executions, logThree).agent.run(undefined, {
        resume: two,
        approvals: { [twoId]: { answer: 'approved', content: ok } },
        durable: threePort,
      }),
    )
    expect(threeEvents.at(-1)).toMatchObject({ type: 'run.finished', stopReason: 'end' })

    expect(executions).toHaveLength(3)
    for (const log of [logOne, logTwo, logThree]) {
      expect(log.filter((entry) => entry === 'execute')).toHaveLength(1)
      expect(log[log.indexOf('execute') - 1]).toBe(`save:begin:${one.key}`)
    }
    const begins = [one.port, twoPort, threePort].map(
      (port) => port.saves.find(({ save }) => save.point === 'begin')?.save,
    )
    expect(begins).toEqual([
      { point: 'begin', entry: { key: one.key } },
      { point: 'begin', entry: { key: one.key, attempt: one.requestId } },
      { point: 'begin', entry: { key: one.key, attempt: twoId } },
    ])
    expect(logOne.some((entry) => entry.startsWith('save:settle'))).toBe(false)
    expect(logTwo.some((entry) => entry.startsWith('save:settle'))).toBe(false)
    const unknown = [one.events, twoEvents, threeEvents].flatMap((events) =>
      interruptsOf(events).filter((event) => event.request.outcomeUnknown !== undefined),
    )
    expect(unknown).toEqual([])
    const V = { date, ok }
    expect(threePort.saves.find(({ save }) => save.point === 'settle')?.save).toEqual({
      point: 'settle',
      entry: { key: one.key, attempt: twoId, outcome: { type: 'returned', value: V } },
    })
  })

  it("FR-MI4: given the durable run of FR-MI3 whose save port stops answering after the round-1 retry's begin (the process dies), a recovery with the journal holding that begin and the same answers, and a run whose save port stops answering after round 1's ask returned, before the interrupt save, recovered from its reply checkpoint, when the recoveries run and the unknown-outcome request is then answered approved, then the first ends interrupted with an unknown-outcome request for the same key, execute has run twice in total and not a third time, and approved it runs once more with ctx.answer and ctx.carry undefined; the second ends interrupted with an unknown-outcome request, not a re-run", async () => {
    const executions: Execution[] = []
    const one = await roundOne(executions)
    const approvals: Approvals = { [one.requestId]: { answer: 'approved', content: date } }

    let begun = false
    const died = deferred()
    const dyingPort = savePort({
      journal: [{ key: one.key }],
      answer: (save): SaveAnswer => {
        if (!begun) {
          begun = save.point === 'begin'
          return 'ok'
        }
        died.resolve()
        return 'never'
      },
    })
    // The process dies: its run is abandoned, never resumed or returned.
    void dyingPort.collect(
      publisher([], executions).agent.run(undefined, {
        resume: one.state,
        approvals,
        durable: dyingPort,
      }),
    )
    await died.promise
    expect(executions).toHaveLength(2)

    const journal = [{ key: one.key, attempt: one.requestId }]
    const recoveryPort = savePort({ journal })
    const recovered = await recoveryPort.collect(
      publisher([], executions).agent.run(undefined, {
        resume: one.state,
        approvals,
        durable: recoveryPort,
      }),
    )
    expect(recovered.at(-1)).toEqual({ type: 'run.finished', stopReason: 'interrupted' })
    const [unknown] = interruptsOf(recovered)
    expect(unknown?.request.outcomeUnknown).toEqual({ key: one.key })
    expect(executions).toHaveLength(2)

    if (unknown === undefined) throw new Error('no unknown-outcome request')
    const retryPort = savePort({ journal })
    await retryPort.collect(
      publisher([], executions).agent.run(undefined, {
        resume: JSON.parse(JSON.stringify(unknown.state)),
        approvals: { [unknown.request.requestId]: { answer: 'approved' } },
        durable: retryPort,
      }),
    )
    expect(executions).toHaveLength(3)
    expect(executions[2]).toMatchObject({ answer: undefined, carry: undefined })
    expect(executions[2]?.idempotencyKey).toBe(one.key)

    const lost: Execution[] = []
    const lostDied = deferred()
    const lostPort = savePort({
      answer: (save): SaveAnswer => {
        if (save.point !== 'interrupt') return 'ok'
        lostDied.resolve()
        return 'never'
      },
    })
    void lostPort.collect(
      publisher([publishTurn], lost).agent.run('Publish.', { durable: lostPort }),
    )
    await lostDied.promise
    expect(lost).toHaveLength(1)
    const reply = lostPort.saves.find(({ save }) => save.point === 'reply')?.save
    if (reply === undefined || !('state' in reply)) throw new Error('no reply checkpoint')
    const key = `${reply.state.runId}:1:0`
    const fromReplyPort = savePort({ journal: [{ key }] })
    const fromReply = await fromReplyPort.collect(
      publisher([], lost).agent.run(undefined, { resume: reply.state, durable: fromReplyPort }),
    )
    expect(fromReply.at(-1)).toEqual({ type: 'run.finished', stopReason: 'interrupted' })
    expect(interruptsOf(fromReply).map((event) => event.request.outcomeUnknown)).toEqual([{ key }])
    expect(lost).toHaveLength(1)
  })
})

describe('a returned ask that JSON cannot carry', () => {
  it('ends the call tool_failed without an interrupt when its carry or its form is not JSON (Regression: M6 judge finding, c973b5c)', async () => {
    const asks = [
      toolElicitation(dateForm, { at: new Date(0) } as unknown as JsonValue),
      toolElicitation(dateForm, { size: 1n } as unknown as JsonValue),
      toolElicitation({ message: 'Which date?', requestedSchema: { when: Number.NaN } }),
    ]
    for (const asked of asks) {
      const agent = defineAgent({
        name: 'asker',
        model: scriptedModel([toolTurn([['c1', 'book', '{}']]), textTurn(['Done.'])]),
        tools: [
          {
            name: 'book',
            description: 'Books.',
            inputSchema: { type: 'object' },
            effect: 'external',
            execute: () => asked,
          },
        ],
        budget: { maxSteps: 2 },
        clock: fixedClock(),
        ids: sequentialIds(),
      })
      const events = await collect(agent.run('Book.'))
      expect(interruptsOf(events)).toEqual([])
      const [result] = resultsOf(events)
      expect(result).toMatchObject({ kind: 'error', output: { code: 'tool_failed' } })
      const finished = events.at(-1)
      expect(finished).toMatchObject({ type: 'run.finished', stopReason: 'end' })
    }
  })
})

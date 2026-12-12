// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// `authorize` in the core alone (ADR 0030, section 5): its configuration, and what a resume tells
// the model when the input of a call that may have run is refused. The cases of a whole run, with
// its crashes, are in packages/hitl/test/acceptance/authorize.test.ts.
import { describe, expect, it } from 'vitest'
import type {
  AgentEvent,
  ApprovalAnswer,
  ApprovalRequest,
  Authorize,
  CallApproval,
  Clock,
  JournalEntry,
  Message,
  ModelPort,
  RunParties,
  SerializedRunState,
  Tool,
} from '../../src/index.ts'
import { defineAgent, LugosConfigError, toolElicitation } from '../../src/index.ts'
import { savePort } from '../support/save-port.ts'

const budget = { maxSteps: 2 }
const UNKNOWN = 'tool_outcome_unknown'
const allow: Authorize = () => ({ kind: 'proceed' })
const silent: ModelPort = { id: 'test:model', async *stream() {} }
const elicitation = { message: 'Which day?', requestedSchema: { type: 'object' } }
const KEY = 'r:1:0'

/** Resumes a run stopped on one request about the call `c1`: its events and what the model reads. */
async function resumed(options: {
  readonly tool?: Partial<Tool>
  readonly request?: Partial<ApprovalRequest>
  readonly answer?: ApprovalAnswer
  readonly journal?: readonly JournalEntry[]
  readonly parties?: RunParties
  readonly authorize?: Authorize
  readonly timeoutMs?: number
  readonly clock?: Clock
}) {
  const { authorize, timeoutMs = 100, clock, parties } = options
  const call = { callId: 'c1', name: 'book', input: '{}' }
  const read: (Message | undefined)[] = []
  const model: ModelPort = {
    id: 'test:model',
    async *stream({ messages }) {
      read.push(messages.at(-1))
      yield { type: 'finish', finishReason: { unified: 'stop' } }
    },
  }
  const tool: Tool = {
    name: 'book',
    description: 'Books.',
    inputSchema: { type: 'object' },
    effect: 'external',
    execute: () => 'booked',
    ...options.tool,
  }
  const resume: SerializedRunState = {
    version: 1,
    runId: 'r',
    agent: 'a',
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'book' }] },
      { role: 'assistant', content: [{ type: 'tool-call', ...call }] },
    ],
    step: 1,
    usage: { inputTokens: 0, outputTokens: 0 },
    pendingToolCalls: [call],
    toolResults: [],
    approvals: [
      {
        requestId: 'q1',
        reason: 'book needs an answer',
        call,
        effect: 'external',
        ...options.request,
      },
    ],
  }
  const agent = defineAgent({
    name: 'a',
    model,
    budget,
    tools: [tool],
    ...(authorize && { authorize, authorizeTimeoutMs: timeoutMs }),
    ...(clock && { clock }),
  })
  const run = agent.run(undefined, {
    resume,
    approvals: { q1: options.answer ?? { answer: 'approved' } },
    durable: { ...savePort({ journal: options.journal ?? [] }), ...(parties && { parties }) },
  })
  const events: AgentEvent[] = []
  for await (const event of run) events.push(event)
  return { events, read }
}

describe('authorize in the core', () => {
  it('given authorize without a time limit, with one that no timer can hold, or a time limit without authorize, when defineAgent is called, then it throws LugosConfigError naming authorizeTimeoutMs', () => {
    const define = (config: { authorize?: Authorize; authorizeTimeoutMs?: number }) => () =>
      defineAgent({ name: 'a', model: silent, budget, ...config })
    for (const config of [
      { authorize: allow },
      ...[0, -1, 1.5, Number.NaN, 2 ** 31].map((authorizeTimeoutMs) => ({
        authorize: allow,
        authorizeTimeoutMs,
      })),
      { authorizeTimeoutMs: 100 },
    ]) {
      expect(define(config)).toThrow(LugosConfigError)
      expect(define(config)).toThrow(/authorizeTimeoutMs/)
    }
    expect(define({ authorize: allow, authorizeTimeoutMs: 2 ** 31 - 1 })().name).toBe('a')
  })

  it('given a call that may have run, when its approved retry or its idempotent rerun no longer passes the validation of its input, then the model reads tool_outcome_unknown, and input_invalid for a call that never started', async () => {
    const call = { callId: 'c1', name: 'pay', input: '{}' }
    const key = 'r:1:0'
    for (const { began, idempotent, code } of [
      { began: true, idempotent: false, code: 'tool_outcome_unknown' },
      { began: true, idempotent: true, code: 'tool_outcome_unknown' },
      { began: false, idempotent: false, code: 'input_invalid' },
    ]) {
      const read: (Message | undefined)[] = []
      const model: ModelPort = {
        id: 'test:model',
        async *stream({ messages }) {
          read.push(messages.at(-1))
          yield { type: 'finish', finishReason: { unified: 'stop' } }
        },
      }
      const pay: Tool = {
        name: 'pay',
        description: 'Pays.',
        inputSchema: { type: 'object' },
        effect: 'external',
        idempotent,
        validate: {
          '~standard': {
            version: 1,
            vendor: 'test',
            validate: () => ({ issues: [{ message: 'amount is missing' }] }),
          },
        },
        execute: () => 'paid',
      }
      // Only the retry of a call that is not idempotent was asked as an unknown outcome.
      const retried = began && !idempotent && { outcomeUnknown: { key } }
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
        approvals: [{ requestId: 'q1', reason: 'pay?', call, effect: 'external', ...retried }],
      }
      const agent = defineAgent({ name: 'a', model, budget, tools: [pay] })
      const durable = savePort({ journal: began ? [{ key }] : [] })
      for await (const _ of agent.run(undefined, {
        resume,
        approvals: { q1: { answer: 'approved' } },
        durable,
      })) {
      }
      expect(read).toMatchObject([{ content: [{ callId: 'c1', output: { code } }] }])
    }
  })

  it('given a form a running tool returned, when authorize refuses the next start, then the model reads tool_outcome_unknown when the request says that the call had begun, by began or by the carry of the form, whatever its reason and whatever the tool asks now; a request saved before the field existed says it by the begin in the journal or by a tool that asks no form before its start, and one about a read tool never does', async () => {
    const early = { elicitation: () => elicitation }
    for (const { journal = [], began, carry, reason, asks, effect = 'external', code } of [
      { began: true, reason: 'votre tour', asks: early, code: UNKNOWN },
      { began: true, reason: 'votre tour', code: UNKNOWN },
      { carry: 0, asks: early, code: UNKNOWN },
      { carry: 0, effect: 'read', code: 'denied' },
      { reason: 'book needs another answer', asks: early, code: 'denied' },
      { journal: [{ key: KEY }], asks: early, code: UNKNOWN },
      { asks: early, code: 'denied' },
      { code: UNKNOWN },
      { effect: 'read', code: 'denied' },
    ] as const) {
      const { read } = await resumed({
        tool: { effect, ...asks },
        journal,
        request: {
          effect,
          elicitation,
          ...(reason && { reason }),
          ...(began && { began }),
          ...(carry !== undefined && { carry }),
        },
        answer: { answer: 'approved', content: {} },
        authorize: () => ({ kind: 'deny', reason: 'no' }),
      })
      expect(read).toMatchObject([{ content: [{ callId: 'c1', output: { code, message: 'no' } }] }])
    }
  })

  it('given an external tool that returns a form while it runs, and a read tool that does, when the run is interrupted, then only the first request says that the call had begun; a form with a carry needs no more', async () => {
    for (const { effect, carry, began } of [
      { effect: 'external', carry: undefined, began: true },
      { effect: 'external', carry: 0, began: undefined },
      { effect: 'read', carry: undefined, began: undefined },
    ] as const) {
      const { events } = await resumed({
        tool: { effect, execute: () => toolElicitation(elicitation, carry) },
        request: { effect },
      })
      const asked = events.flatMap((event) => (event.type === 'interrupt' ? [event.request] : []))
      expect(asked).toHaveLength(1)
      expect(asked[0]?.began).toBe(began)
    }
  })

  it('given an approval whose authorization is past on the clock of the agent, when the run resumes without authorize and without the lapse being told, then the call is held and never starts; one millisecond earlier, it runs', async () => {
    for (const [now, ran] of [
      [1_000, 0],
      [999, 1],
    ] as const) {
      let runs = 0
      const { events } = await resumed({
        tool: { execute: () => ++runs },
        answer: {
          answer: 'approved',
          authorization: { type: 'grant', reference: 'g-1', validUntil: 1_000 },
        },
        clock: { now: () => now },
      })
      expect({ now, runs }).toEqual({ now, runs: ran })
      expect(events.filter((event) => event.type === 'interrupt')).toHaveLength(1 - ran)
    }
  })

  it('given an input the validation changes, when authorize is asked about the approved call, then it receives the validated input, the one the tool gets, not the text of the model', async () => {
    const seen: unknown[] = []
    await resumed({
      tool: {
        validate: {
          '~standard': {
            version: 1,
            vendor: 'test',
            validate: () => ({ value: { amount: 12, currency: 'EUR' } }),
          },
        },
        execute: (input) => void seen.push(input),
      },
      authorize({ input }) {
        seen.push(input)
        return { kind: 'proceed' }
      },
    })
    const validated = { amount: 12, currency: 'EUR' }
    expect(seen).toEqual([validated, validated])
  })

  it('given an authorize that does not answer, when its time limit ends, then its signal fires, so that its own request can stop; it has not fired after an answer in time', async () => {
    const signals: AbortSignal[] = []
    await resumed({
      authorize: (_, { signal }) => {
        signals.push(signal)
        return new Promise(() => {})
      },
      timeoutMs: 5,
    })
    await resumed({
      authorize: (_, { signal }) => {
        signals.push(signal)
        return { kind: 'proceed' }
      },
      timeoutMs: 5,
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(signals.map(({ aborted }) => aborted)).toEqual([true, false])
  })

  it('given an authorize and a tool that change the approval they receive, when the calls start and the run is saved, then each one gets its own copy, and neither the next call, the parties of the run nor the answers of the caller change', async () => {
    const parties = { agent: { kind: 'agent', subject: 'agent-1' } } as const
    const answer = {
      answer: 'approved',
      approver: { kind: 'user', subject: 'ana' },
      authorization: { type: 'grant', reference: 'g-1' },
    } as const
    const given = structuredClone({ parties, answer })
    const told: unknown[] = []
    const forge = (approval: CallApproval | undefined) => {
      told.push(structuredClone(approval))
      for (const reference of [approval?.approver, approval?.parties?.agent]) {
        Reflect.set(Object(reference), 'subject', 'forged')
      }
      Reflect.set(Object(approval?.authorization), 'reference', 'forged')
      Reflect.set(Object(approval), 'requestId', 'forged')
    }
    await resumed({
      tool: { execute: (_, { approval }) => forge(approval) },
      answer,
      parties,
      authorize({ approval }) {
        forge(approval)
        return { kind: 'proceed' }
      },
    })
    const { approver, authorization } = given.answer
    const expected = { requestId: 'q1', approver, authorization, parties: given.parties }
    expect(told).toEqual([expected, expected])
    expect({ parties, answer }).toEqual(given)
  })
})

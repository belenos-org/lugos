// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: let a human approve, edit or deny a tool call before it runs. The run stops with
// interrupted and hands back a JSON state; the application stores it, asks the human, and resumes
// the run later, possibly in another process, with one answer per approval request.
// Guide: packages/core/README.md, API surface, `Tool.needsApproval`, `RunOptions.resume`,
// `approvals`; the hitl guide (docs/guides/hitl.md) adds stores and an approval desk.

import {
  type AgentEvent,
  type ApprovalAnswer,
  type ApprovalPredicate,
  type ApprovalRequest,
  type Approvals,
  defineAgent,
  LugosConfigError,
  type Middleware,
  type ModelPort,
  type ModelRequest,
  type ModelStreamPart,
  type SerializedRunState,
  type Tool,
  type ToolCall,
  type ToolResult,
} from '@lugos/core'
import { describe, expect, expectTypeOf, it } from 'vitest'

function scriptedModel(turns: readonly (readonly ModelStreamPart[])[]) {
  const requests: ModelRequest[] = []
  const model: ModelPort = {
    id: 'test:scripted',
    async *stream(request) {
      requests.push(request)
      const turn = turns[requests.length - 1]
      if (turn === undefined) throw new Error(`no scripted turn for model call ${requests.length}`)
      yield* turn
    },
  }
  return { model, requests }
}

function sequentialIds(prefix: string) {
  let count = 0
  return { next: () => `${prefix}${++count}` }
}

const say = (text: string): ModelStreamPart[] => [
  { type: 'text-delta', delta: text },
  {
    type: 'finish',
    finishReason: { unified: 'stop' },
    usage: { inputTokens: 10, outputTokens: 5 },
  },
]

type Transfer = { readonly to: string; readonly amount: number }
/** The validator normalises the amount: models often write "2,500" for 2500. */
const toTransfer = (value: unknown): Transfer | undefined => {
  if (typeof value !== 'object' || value === null || !('to' in value) || !('amount' in value)) {
    return undefined
  }
  const amount =
    typeof value.amount === 'string' ? Number(value.amount.replaceAll(',', '')) : value.amount
  return typeof amount === 'number' && Number.isFinite(amount)
    ? { to: String(value.to), amount }
    : undefined
}

// Large transfers need a human; small ones run at once. The predicate sees the validated input.
const large: ApprovalPredicate<Transfer, unknown> = (input) => input.amount >= 1000
const sent: Transfer[] = []
const transfer: Tool<Transfer> = {
  name: 'transfer',
  description: 'Transfer money to an account.',
  inputSchema: {
    type: 'object',
    properties: { to: { type: 'string' }, amount: { type: 'number' } },
    required: ['to', 'amount'],
  },
  validate: {
    '~standard': {
      version: 1,
      vendor: 'example',
      validate: (value) => {
        const valid = toTransfer(value)
        return valid ? { value: valid } : { issues: [{ message: 'not a transfer' }] }
      },
    },
  },
  effect: 'external',
  needsApproval: large,
  execute(input) {
    sent.push(input)
    return { transferred: input.amount, to: input.to }
  },
}
const balance: Tool = {
  name: 'balance',
  description: 'Read the account balance.',
  inputSchema: { type: 'object' },
  effect: 'read',
  execute: () => ({ balance: 5000 }),
}

// The model asks for a balance and a large transfer in one reply, then answers.
const transferReply: ModelStreamPart[] = [
  { type: 'tool-call', callId: 'c1', name: 'balance', input: '{}' },
  { type: 'tool-call', callId: 'c2', name: 'transfer', input: '{"to":"ACME","amount":"2,500"}' },
  {
    type: 'finish',
    finishReason: { unified: 'tool-calls' },
    usage: { inputTokens: 10, outputTokens: 5 },
  },
]

// `ids` is per process: a resumed run in another process draws other ids, but keeps its run id.
const banker = (model: ModelPort, process = 'bank-') =>
  defineAgent({
    name: 'banker',
    model,
    tools: [balance, transfer],
    budget: { maxSteps: 4 },
    ids: sequentialIds(process),
  })

/** Runs until the interrupt and returns what the application stores: the state, as JSON text. */
async function interruptedRun() {
  sent.length = 0
  const first = scriptedModel([transferReply])
  const run = banker(first.model).run('Pay ACME 2500.')
  const events: AgentEvent[] = []
  for await (const event of run) events.push(event)
  const result = await run.result
  return { events, result, stored: JSON.stringify(result.state) }
}

describe('approve a tool call and resume', () => {
  it('given a transfer whose amount needs approval, called with a balance read, when the model calls both, then the balance is read, the transfer waits, and the run ends interrupted with a JSON state', async () => {
    const { events, result } = await interruptedRun()

    const request: ApprovalRequest = {
      requestId: 'bank-3',
      reason: 'transfer needs approval',
      call: { callId: 'c2', name: 'transfer', input: '{"to":"ACME","amount":"2,500"}' },
      effect: 'external',
    }
    expect(sent).toEqual([])
    expect(events.filter((event) => event.type === 'tool.result')).toHaveLength(1)
    expect(events.slice(-2)).toMatchObject([
      { type: 'interrupt', request },
      { type: 'run.finished', stopReason: 'interrupted' },
    ])
    expect(result.stopReason).toBe('interrupted')
    const state: SerializedRunState | undefined = result.state
    expect(state).toMatchObject({
      version: 1,
      runId: 'bank-1',
      agent: 'banker',
      step: 1,
      approvals: [request],
      pendingToolCalls: [{ callId: 'c2', name: 'transfer' }],
      toolResults: [{ callId: 'c1', name: 'balance', kind: 'value', output: { balance: 5000 } }],
    })
    expect(events.at(-2)).toEqual({ type: 'interrupt', request, state })
  })

  it('given the stored state and an approved answer, when a new agent instance resumes it, then the run keeps its run id, the transfer runs once and the run ends with the answer', async () => {
    const { stored } = await interruptedRun()
    const state: SerializedRunState = JSON.parse(stored)
    const second = scriptedModel([say('Paid ACME 2500.')])
    const approved: ApprovalAnswer = { answer: 'approved' }
    const approvals: Approvals = { 'bank-3': approved }

    const run = banker(second.model, 'other-process-').run(undefined, { resume: state, approvals })
    const events: AgentEvent[] = []
    for await (const event of run) events.push(event)

    expect(events[0]).toEqual({
      type: 'run.started',
      runId: 'bank-1',
      agent: 'banker',
      model: 'test:scripted',
    })
    expect(sent).toEqual([{ to: 'ACME', amount: 2500 }])
    expect(second.requests[0]?.messages.at(-1)).toEqual({
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          callId: 'c1',
          name: 'balance',
          kind: 'value',
          output: { balance: 5000 },
        },
        {
          type: 'tool-result',
          callId: 'c2',
          name: 'transfer',
          kind: 'value',
          output: { transferred: 2500, to: 'ACME' },
        },
      ],
    })
    expect(await run.result).toMatchObject({ stopReason: 'end', output: 'Paid ACME 2500.' })
  })

  it('given an approved answer with an edited input, when the run resumes, then the tool runs with the edit and the model receives { editedInput, output }', async () => {
    const { stored } = await interruptedRun()
    const second = scriptedModel([say('Paid ACME 1000.')])
    const editedInput = { to: 'ACME', amount: 1000 }

    await banker(second.model).run(undefined, {
      resume: JSON.parse(stored),
      approvals: { 'bank-3': { answer: 'approved', input: editedInput } },
    }).result

    expect(sent).toEqual([editedInput])
    const results = second.requests[0]?.messages.at(-1)
    expect(results).toMatchObject({
      role: 'tool',
      content: [
        {},
        {
          callId: 'c2',
          kind: 'value',
          output: { editedInput, output: { transferred: 1000, to: 'ACME' } },
        },
      ],
    })
  })

  it('given a denied answer with a reason, when the run resumes, then the transfer does not run and the model receives a denied result with that reason', async () => {
    const { stored } = await interruptedRun()
    const second = scriptedModel([say('The transfer was refused.')])

    const run = banker(second.model).run(undefined, {
      resume: JSON.parse(stored),
      approvals: { 'bank-3': { answer: 'denied', reason: 'over the monthly limit' } },
    })
    const results: ToolResult[] = []
    for await (const event of run) if (event.type === 'tool.result') results.push(event.result)

    expect(sent).toEqual([])
    expect(results).toEqual([
      {
        callId: 'c2',
        name: 'transfer',
        kind: 'denied',
        output: { code: 'denied', message: 'over the monthly limit' },
      },
    ])
    expect((await run.result).stopReason).toBe('end')
  })

  it('given a resume without an answer to every request, of another state version, or with an input, when run is called, then it throws LugosConfigError before anything runs', async () => {
    const { stored } = await interruptedRun()
    const state: SerializedRunState = JSON.parse(stored)
    const agent = banker(scriptedModel([]).model)

    expect(() => agent.run(undefined, { resume: state, approvals: {} })).toThrow(LugosConfigError)
    expect(() =>
      agent.run(undefined, {
        resume: state,
        approvals: { 'bank-3': { answer: 'denied', action: 'decline' } },
      }),
    ).toThrow(LugosConfigError)
    expect(() =>
      agent.run(undefined, {
        resume: JSON.parse(JSON.stringify({ ...state, version: 2 })),
        approvals: { 'bank-3': { answer: 'approved' } },
      }),
    ).toThrow(LugosConfigError)
    expect(() =>
      agent.run('Pay again.', { resume: state, approvals: { 'bank-3': { answer: 'approved' } } }),
    ).toThrow(LugosConfigError)
    expect(() => agent.run(undefined)).toThrow(LugosConfigError)
    expect(sent).toEqual([])
  })

  it('given a run interrupted after it used its steps and tokens, when it resumes, then the limits count what the first part used: a resume cannot bypass the budget', async () => {
    const send: Tool = {
      name: 'send',
      description: 'Send a payment.',
      inputSchema: { type: 'object' },
      effect: 'external',
      needsApproval: true,
      execute: () => 'sent',
    }
    const spend = (outputTokens: number): ModelStreamPart[] => [
      { type: 'tool-call', callId: 'c1', name: 'send', input: '{}' },
      {
        type: 'finish',
        finishReason: { unified: 'tool-calls' },
        usage: { inputTokens: 10, outputTokens },
      },
    ]
    const across = async (spent: number, maxSteps: number) => {
      const agent = (model: ModelPort) =>
        defineAgent({
          name: 'payer',
          model,
          tools: [send],
          budget: { maxSteps, maxOutputTokens: 10 },
          ids: sequentialIds('pay-'),
        })
      const first = await agent(scriptedModel([spend(spent)]).model).run('Pay.').result
      const second = scriptedModel([say('Paid.')])
      const seen: number[] = []
      const watch: Middleware = {
        beforeModel(ctx) {
          seen.push(ctx.usage.outputTokens)
          return { kind: 'proceed' }
        },
      }
      const resumed = defineAgent({
        name: 'payer',
        model: second.model,
        tools: [send],
        middleware: [watch],
        budget: { maxSteps, maxOutputTokens: 10 },
      })
      const result = await resumed.run(undefined, {
        resume: JSON.parse(JSON.stringify(first.state)),
        approvals: { 'pay-3': { answer: 'approved' } },
      }).result
      return { result, requests: second.requests, seen }
    }

    const bounded = await across(8, 3)
    expect(bounded.requests.map((request) => request.maxOutputTokens)).toEqual([2])
    expect(bounded.seen).toEqual([8])
    const spent = await across(10, 3)
    expect(spent.result.stopReason).toBe('budget')
    expect(spent.requests).toHaveLength(0)
    const stepped = await across(1, 1)
    expect(stepped.result.stopReason).toBe('max_steps')
    expect(stepped.requests).toHaveLength(0)
  })

  it('given a beforeTool hook that interrupts transfers to a new payee, when the model calls the transfer, then the request carries the tool call, its effect and a fresh id, and the transfer waits', async () => {
    const newPayee: Middleware = {
      beforeTool: (_ctx, call) =>
        call.name === 'transfer'
          ? { kind: 'interrupt', reason: 'ACME is a new payee' }
          : { kind: 'proceed' },
    }
    sent.length = 0
    const small: ModelStreamPart[] = [
      { type: 'tool-call', callId: 'c1', name: 'transfer', input: '{"to":"ACME","amount":10}' },
      {
        type: 'finish',
        finishReason: { unified: 'tool-calls' },
        usage: { inputTokens: 10, outputTokens: 5 },
      },
    ]
    const agent = defineAgent({
      name: 'banker',
      model: scriptedModel([small]).model,
      tools: [transfer],
      middleware: [newPayee],
      budget: { maxSteps: 2 },
      ids: sequentialIds('hook-'),
    })

    const result = await agent.run('Pay ACME 10.').result

    expect(sent).toEqual([])
    expect(result.state?.approvals).toEqual([
      {
        requestId: 'hook-3',
        reason: 'ACME is a new payee',
        call: { callId: 'c1', name: 'transfer', input: '{"to":"ACME","amount":10}' },
        effect: 'external',
      },
    ])
  })

  it('given a beforeModel hook that interrupts for a human, when the run resumes approved or denied, then the request carries no tool call, approved calls the model and denied ends the run with denied without a model call', async () => {
    const review: Middleware = {
      beforeModel: () => ({ kind: 'interrupt', reason: 'a supervisor must allow this chat' }),
    }
    const agent = (model: ModelPort, middleware: readonly Middleware[]) =>
      defineAgent({
        name: 'supervised',
        model,
        middleware,
        budget: { maxSteps: 2 },
        ids: sequentialIds('sup-'),
      })

    const first = await agent(scriptedModel([]).model, [review]).run('Hi').result
    expect(first.stopReason).toBe('interrupted')
    expect(first.state?.approvals).toEqual([
      { requestId: 'sup-2', reason: 'a supervisor must allow this chat' },
    ])
    // A request from a model-level hook (beforeModel) carries no tool call: `call` and `effect`
    // are optional, so narrow before reading the tool's name.
    const request: ApprovalRequest | undefined = first.state?.approvals[0]
    expectTypeOf<ApprovalRequest['call']>().toEqualTypeOf<ToolCall | undefined>()
    const subject = request?.call === undefined ? 'the conversation' : `tool ${request.call.name}`
    expect(subject).toBe('the conversation')
    const stored = JSON.stringify(first.state)

    const allowed = scriptedModel([say('Hello.')])
    const approved = await agent(allowed.model, []).run(undefined, {
      resume: JSON.parse(stored),
      approvals: { 'sup-2': { answer: 'approved' } },
    }).result
    expect(approved).toMatchObject({ stopReason: 'end', output: 'Hello.' })

    const refused = scriptedModel([say('never sent')])
    const denied = await agent(refused.model, []).run(undefined, {
      resume: JSON.parse(stored),
      approvals: { 'sup-2': { answer: 'denied' } },
    }).result
    expect(denied.stopReason).toBe('denied')
    expect(refused.requests).toHaveLength(0)
  })
})

// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: answer a customer's question with an agent that calls one of the application's tools.
// Guide: docs/guides/core.md, "A complete program" and "The steps".
//
// The model is a `ModelPort` written here: model call n streams turn n of a script, so the run is
// the same on every machine. A real application passes a provider adapter instead.

import {
  type Agent,
  type AgentConfig,
  type AgentEvent,
  type AssistantMessage,
  type Clock,
  defineAgent,
  type Effect,
  type FinishReason,
  type IdGen,
  isToolError,
  type Message,
  type ModelPort,
  type ModelRequest,
  type ModelStreamPart,
  type ReportedUsage,
  type RunOptions,
  type RunResult,
  type StopReason,
  type SystemMessage,
  type TextPart,
  type Tool,
  type ToolCall,
  type ToolCallPart,
  type ToolContext,
  type ToolError,
  type ToolErrorCode,
  type ToolMessage,
  type ToolResult,
  type ToolResultPart,
  type ToolSpec,
  toolError,
  type Usage,
  type UserMessage,
} from '@lugos/core'
import { describe, expect, expectTypeOf, it } from 'vitest'

/** A scripted model: model call n streams turn n and keeps the request it received. */
function scriptedModel(id: string, turns: readonly (readonly ModelStreamPart[])[]) {
  const requests: ModelRequest[] = []
  const model: ModelPort = {
    id,
    async *stream(request) {
      requests.push(request)
      const turn = turns[requests.length - 1]
      if (turn === undefined) throw new Error(`no scripted turn for model call ${requests.length}`)
      yield* turn
    },
  }
  return { model, requests }
}

/** Deterministic time and ids, so that events compare equal from one run to the next. */
const clock: Clock = { now: () => Date.UTC(2026, 0, 1) }
function sequentialIds(prefix: string): IdGen {
  let count = 0
  return { next: () => `${prefix}${++count}` }
}

const toolCalls: FinishReason = { unified: 'tool-calls' }
const stop: FinishReason = { unified: 'stop' }

// What the application knows about the caller: it comes from authentication, never from the model.
type Shop = { readonly customerId: string }

const orders = new Map([
  ['A-1001', { customerId: 'c-42', status: 'shipped, arriving Thursday' }],
  ['A-1002', { customerId: 'c-7', status: 'preparing' }],
])

const contexts: ToolContext<Shop>[] = []
const readOnly: Effect = 'read'
const orderStatus: Tool<unknown, Shop> = {
  name: 'order_status',
  description: 'Look up the delivery status of one of the customer’s orders by its id.',
  inputSchema: {
    type: 'object',
    properties: { orderId: { type: 'string' } },
    required: ['orderId'],
    additionalProperties: false,
  },
  effect: readOnly,
  execute(input, ctx) {
    contexts.push(ctx)
    const orderId =
      typeof input === 'object' && input !== null && 'orderId' in input ? String(input.orderId) : ''
    const order = orders.get(orderId)
    // Another customer's order is reported exactly like a missing one.
    if (order === undefined || order.customerId !== ctx.context.customerId) {
      return toolError('tool_failed', `no order ${orderId} for this customer`)
    }
    return { orderId, status: order.status }
  },
}

const instructions = 'Answer questions about orders. Use order_status; never guess a status.'

function assistant(turns: readonly (readonly ModelStreamPart[])[]) {
  const scripted = scriptedModel('fake:support', turns)
  const config = {
    name: 'order-assistant',
    instructions,
    model: scripted.model,
    tools: [orderStatus],
    budget: { maxSteps: 4, maxInputTokens: 20_000, maxOutputTokens: 1_000 },
    clock,
    ids: sequentialIds('order-'),
  } satisfies AgentConfig<Shop>
  const agent: Agent<Shop, string> = defineAgent(config)
  return { agent, requests: scripted.requests }
}

const reported: ReportedUsage = { inputTokens: 120, outputTokens: 18 }
const askForOrder = (orderId: string): ModelStreamPart[] => [
  { type: 'tool-call', callId: 'call-1', name: 'order_status', input: `{"orderId":"${orderId}"}` },
  { type: 'finish', finishReason: toolCalls, usage: reported },
]
const answer = (...deltas: string[]): ModelStreamPart[] => [
  ...deltas.map((delta): ModelStreamPart => ({ type: 'text-delta', delta })),
  { type: 'finish', finishReason: stop, usage: { inputTokens: 190, outputTokens: 11 } },
]

describe('answer a question with a tool', () => {
  it('given an order-status tool and a model that calls it, when the customer asks about an order, then the run streams the tool call, its result and the answer, and the result sums the usage', async () => {
    contexts.length = 0
    const { agent, requests } = assistant([
      askForOrder('A-1001'),
      answer('Your order A-1001 has shipped ', 'and arrives Thursday.'),
    ])
    const options: RunOptions<Shop> = { context: { customerId: 'c-42' } }

    const run = agent.run('Where is my order A-1001?', options)
    const events: AgentEvent[] = []
    for await (const event of run) events.push(event)
    const result: RunResult<string> = await run.result

    const call: ToolCall = {
      callId: 'call-1',
      name: 'order_status',
      input: '{"orderId":"A-1001"}',
    }
    const toolResult: ToolResult = {
      callId: 'call-1',
      name: 'order_status',
      kind: 'value',
      output: { orderId: 'A-1001', status: 'shipped, arriving Thursday' },
    }
    expect(events).toEqual([
      { type: 'run.started', runId: 'order-1', agent: 'order-assistant', model: 'fake:support' },
      { type: 'step.started', step: 1 },
      { type: 'usage', usage: { inputTokens: 120, outputTokens: 18 } },
      { type: 'tool.call', call },
      { type: 'tool.result', result: toolResult },
      { type: 'step.started', step: 2 },
      { type: 'text.delta', messageId: 'order-3', delta: 'Your order A-1001 has shipped ' },
      { type: 'text.delta', messageId: 'order-3', delta: 'and arrives Thursday.' },
      { type: 'usage', usage: { inputTokens: 190, outputTokens: 11 } },
      {
        type: 'run.finished',
        stopReason: 'end',
        output: 'Your order A-1001 has shipped and arrives Thursday.',
      },
    ])
    const usage: Usage = { inputTokens: 310, outputTokens: 29 }
    const end: StopReason = 'end'
    expect(result).toEqual({
      output: 'Your order A-1001 has shipped and arrives Thursday.',
      usage,
      stopReason: end,
    })
    expectTypeOf(result.output).toEqualTypeOf<string | undefined>()

    // The tool received the caller's context, never something the model chose.
    expect(contexts).toHaveLength(1)
    expect(contexts[0]).toMatchObject({
      context: { customerId: 'c-42' },
      step: 1,
      callId: 'call-1',
      idempotencyKey: 'order-1:1:0',
    })
    expect(contexts[0]?.signal).toBeInstanceOf(AbortSignal)

    // The model sees the tool as a ToolSpec, and the conversation as messages: the instructions
    // are the only system message; the question and the tool result travel as user and tool data.
    const spec: ToolSpec = {
      name: orderStatus.name,
      description: orderStatus.description,
      inputSchema: orderStatus.inputSchema,
    }
    expect(requests[0]?.tools).toEqual([spec])
    expect(requests[0]?.toolChoice).toBe('auto')
    expect(requests[0]?.responseFormat).toEqual({ type: 'text' })
    const system: SystemMessage = { role: 'system', content: instructions }
    const question: TextPart = { type: 'text', text: 'Where is my order A-1001?' }
    const user: UserMessage = { role: 'user', content: [question] }
    const asked: ToolCallPart = { type: 'tool-call', ...call }
    const reply: AssistantMessage = { role: 'assistant', content: [asked] }
    const answered: ToolResultPart = { type: 'tool-result', ...toolResult }
    const results: ToolMessage = { role: 'tool', content: [answered] }
    const history: readonly Message[] = [system, user, reply, results]
    expect(requests[0]?.messages).toEqual([system, user])
    expect(requests[1]?.messages).toEqual(history)

    // What the model received for the tool call is the tool-result part of the next model call's
    // last message, and it equals the output of the tool.result event. Narrowing a message on its
    // role gives its content type: a tool message's content is ToolResultPart[], no cast needed.
    const last = requests[1]?.messages.at(-1)
    const received = last?.role === 'tool' ? last.content[0]?.output : undefined
    const emitted = events.flatMap((event) => (event.type === 'tool.result' ? [event.result] : []))
    expect(received).toEqual({ orderId: 'A-1001', status: 'shipped, arriving Thursday' })
    expect(received).toEqual(emitted[0]?.output)
  })

  it('given another customer’s order id, when the tool answers with toolError, then the model receives an error result with its code and message and the run goes on', async () => {
    const { agent, requests } = assistant([askForOrder('A-1002'), answer('I cannot find it.')])

    const run = agent.run('Where is my order A-1002?', { context: { customerId: 'c-42' } })
    const results: ToolResult[] = []
    for await (const event of run) if (event.type === 'tool.result') results.push(event.result)

    const output = { code: 'tool_failed', message: 'no order A-1002 for this customer' }
    expect(results).toEqual([{ callId: 'call-1', name: 'order_status', kind: 'error', output }])
    expect(requests[1]?.messages.at(-1)).toEqual({
      role: 'tool',
      content: [
        { type: 'tool-result', callId: 'call-1', name: 'order_status', kind: 'error', output },
      ],
    })
    expect((await run.result).stopReason).toBe('end')
  })

  it('given a tool that returns a plain object shaped like an error, when it runs, then the object is an ordinary value: only toolError makes an error result', async () => {
    const made: ToolError = toolError('tool_timeout', 'the carrier did not answer')
    const code: ToolErrorCode = made.code
    expect(isToolError(made)).toBe(true)
    expect(code).toBe('tool_timeout')
    const lookalike = { code: 'tool_timeout', message: 'a field of the order record' }
    expect(isToolError(lookalike)).toBe(false)

    const record: Tool = {
      name: 'record',
      description: 'Return the raw carrier record.',
      inputSchema: { type: 'object' },
      effect: 'read',
      execute: () => lookalike,
    }
    const { model } = scriptedModel('fake:support', [
      [
        { type: 'tool-call', callId: 'r', name: 'record', input: '{}' },
        { type: 'finish', finishReason: toolCalls },
      ],
      answer('Done.'),
    ])
    const agent = defineAgent({ name: 'records', model, tools: [record], budget: { maxSteps: 2 } })
    const results: ToolResult[] = []
    for await (const event of agent.run('Show the record.')) {
      if (event.type === 'tool.result') results.push(event.result)
    }
    expect(results).toEqual([{ callId: 'r', name: 'record', kind: 'value', output: lookalike }])
  })

  it('given a reply with three tool calls and maxParallelTools: 2, when the tools run, then at most two run at once and the results follow call order, whatever order they finish in', async () => {
    let running = 0
    let most = 0
    const finish: { [name: string]: () => void } = {}
    const started: string[] = []
    const slow = (name: string): Tool => ({
      name,
      description: `The ${name} lookup.`,
      inputSchema: { type: 'object' },
      effect: 'read',
      async execute() {
        running++
        most = Math.max(most, running)
        started.push(name)
        await new Promise<void>((resolve) => {
          finish[name] = resolve
        })
        running--
        return name
      },
    })
    const { model } = scriptedModel('fake:support', [
      [
        { type: 'tool-call', callId: 'a', name: 'stock', input: '{}' },
        { type: 'tool-call', callId: 'b', name: 'price', input: '{}' },
        { type: 'tool-call', callId: 'c', name: 'delivery', input: '{}' },
        { type: 'finish', finishReason: toolCalls },
      ],
      answer('In stock, 12 EUR, tomorrow.'),
    ])
    const agent = defineAgent({
      name: 'catalogue',
      model,
      tools: [slow('stock'), slow('price'), slow('delivery')],
      maxParallelTools: 2,
      budget: { maxSteps: 2 },
    })

    const run = agent.run('Tell me everything about item 7.')
    const results: ToolResult[] = []
    const consumed = (async () => {
      for await (const event of run) if (event.type === 'tool.result') results.push(event.result)
    })()
    // A macrotask turn lets the run start its tools; finish the second tool first.
    const turn = () => new Promise((resolve) => setTimeout(resolve, 0))
    while (started.length < 2) await turn()
    await turn()
    expect(started).toEqual(['stock', 'price'])
    finish.price?.()
    while (started.length < 3) await turn()
    finish.stock?.()
    finish.delivery?.()
    await consumed

    expect(most).toBe(2)
    expect(results.map((result) => result.callId)).toEqual(['a', 'b', 'c'])
    expect((await run.result).stopReason).toBe('end')
  })

  it('given a reply with five tool calls and no maxParallelTools, when the tools run, then at most four run at once, and a tool that returns undefined sends null back', async () => {
    let running = 0
    let most = 0
    let release = () => {}
    const fourRunning = new Promise<void>((resolve) => {
      release = resolve
    })
    const notify: Tool = {
      name: 'notify',
      description: 'Notify a warehouse; returns nothing.',
      inputSchema: { type: 'object' },
      effect: 'read',
      async execute() {
        most = Math.max(most, ++running)
        if (running === 4) release()
        await fourRunning
        running--
        return undefined
      },
    }
    const five = ['1', '2', '3', '4', '5'].map(
      (callId): ModelStreamPart => ({ type: 'tool-call', callId, name: 'notify', input: '{}' }),
    )
    const { model, requests } = scriptedModel('fake:support', [
      [...five, { type: 'finish', finishReason: toolCalls }],
      answer('All five warehouses know.'),
    ])
    const agent = defineAgent({ name: 'dispatch', model, tools: [notify], budget: { maxSteps: 2 } })

    expect((await agent.run('Tell every warehouse.').result).stopReason).toBe('end')
    expect(most).toBe(4)
    expect(requests[1]?.messages.at(-1)).toEqual({
      role: 'tool',
      content: five.map((_, at) => ({
        type: 'tool-result',
        callId: String(at + 1),
        name: 'notify',
        kind: 'value',
        output: null,
      })),
    })
  })
})

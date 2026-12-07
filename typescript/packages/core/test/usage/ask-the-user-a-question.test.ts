// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: let a tool ask the user a question before it acts. A tool declares the question up front
// with `elicitation(input)`, or asks from inside `execute` by returning `toolElicitation(...)`.
// Either way the run ends interrupted; it resumes with the user's answer as `ctx.answer`.
// Guide: packages/core/README.md, API surface, `Tool.elicitation` and `toolElicitation`.

import {
  type AgentEvent,
  defineAgent,
  type Elicitation,
  isToolElicitation,
  type JsonValue,
  LugosConfigError,
  type ModelPort,
  type ModelRequest,
  type ModelStreamPart,
  type Tool,
  type ToolContext,
  type ToolElicitation,
  type ToolResult,
  toolElicitation,
} from '@lugos/core'
import { describe, expect, it } from 'vitest'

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

const callTool = (name: string): ModelStreamPart[] => [
  { type: 'tool-call', callId: 'c1', name, input: '{}' },
  {
    type: 'finish',
    finishReason: { unified: 'tool-calls' },
    usage: { inputTokens: 10, outputTokens: 5 },
  },
]
const say = (text: string): ModelStreamPart[] => [
  { type: 'text-delta', delta: text },
  {
    type: 'finish',
    finishReason: { unified: 'stop' },
    usage: { inputTokens: 10, outputTokens: 5 },
  },
]

async function resultsOf(run: AsyncIterable<AgentEvent>): Promise<ToolResult[]> {
  const results: ToolResult[] = []
  for await (const event of run) if (event.type === 'tool.result') results.push(event.result)
  return results
}

// The question and the shape of its answer use MCP's field names; lugos does not read the schema.
const whichSize: Elicitation = {
  message: 'Which size do you want?',
  requestedSchema: {
    type: 'object',
    properties: { size: { type: 'string', enum: ['S', 'M', 'L'] } },
  },
}

describe('ask the user a question', () => {
  it('given a tool with an elicitation, when the model calls it, then execute does not run and the run ends interrupted with the question; resumed with the user’s content, the tool runs once with ctx.answer', async () => {
    const answers: (JsonValue | undefined)[] = []
    const order: Tool = {
      name: 'order_shirt',
      description: 'Order a shirt in the size the user picks.',
      inputSchema: { type: 'object' },
      effect: 'write',
      elicitation: () => whichSize,
      execute(_input, ctx: ToolContext) {
        answers.push(ctx.answer)
        return { ordered: ctx.answer }
      },
    }
    const shop = (model: ModelPort) =>
      defineAgent({
        name: 'shop',
        model,
        tools: [order],
        budget: { maxSteps: 3 },
        ids: sequentialIds('shop-'),
      })

    const asked = await shop(scriptedModel([callTool('order_shirt')]).model).run(
      'Order me a shirt.',
    ).result
    expect(answers).toEqual([])
    expect(asked.stopReason).toBe('interrupted')
    expect(asked.state?.approvals).toEqual([
      {
        requestId: 'shop-3',
        reason: 'order_shirt needs an answer',
        call: { callId: 'c1', name: 'order_shirt', input: '{}' },
        effect: 'write',
        elicitation: whichSize,
      },
    ])
    const stored = JSON.stringify(asked.state)

    const second = scriptedModel([say('Your size M shirt is ordered.')])
    const content = { size: 'M' }
    const results = await resultsOf(
      shop(second.model).run(undefined, {
        resume: JSON.parse(stored),
        approvals: { 'shop-3': { answer: 'approved', content } },
      }),
    )
    expect(answers).toEqual([content])
    expect(results).toEqual([
      { callId: 'c1', name: 'order_shirt', kind: 'value', output: { ordered: content } },
    ])

    // An approval without content, or with an edited input, does not answer a question.
    const agent = shop(scriptedModel([]).model)
    expect(() =>
      agent.run(undefined, {
        resume: JSON.parse(stored),
        approvals: { 'shop-3': { answer: 'approved' } },
      }),
    ).toThrow(LugosConfigError)
    expect(() =>
      agent.run(undefined, {
        resume: JSON.parse(stored),
        approvals: { 'shop-3': { answer: 'approved', input: { size: 'L' } } },
      }),
    ).toThrow(LugosConfigError)

    // A user who declines: the tool does not run and the model learns the tool call was denied.
    const declined = await resultsOf(
      shop(scriptedModel([say('No shirt then.')]).model).run(undefined, {
        resume: JSON.parse(stored),
        approvals: { 'shop-3': { answer: 'denied', reason: 'changed my mind', action: 'decline' } },
      }),
    )
    expect(answers).toHaveLength(1)
    expect(declined).toEqual([
      {
        callId: 'c1',
        name: 'order_shirt',
        kind: 'denied',
        output: { code: 'denied', message: 'changed my mind' },
      },
    ])
  })

  it('given a tool that asks from inside execute with toolElicitation and a carry, when it is resumed approved, then execute runs again with ctx.answer and ctx.carry, under the same idempotency key', async () => {
    type Seen = { readonly answer?: JsonValue; readonly carry?: JsonValue; readonly key: string }
    const seen: Seen[] = []
    const book: Tool = {
      name: 'book_table',
      description: 'Book a table; the restaurant may ask for another time.',
      inputSchema: { type: 'object' },
      effect: 'external',
      execute(_input, ctx) {
        seen.push({
          key: ctx.idempotencyKey,
          ...(ctx.answer !== undefined && { answer: ctx.answer }),
          ...(ctx.carry !== undefined && { carry: ctx.carry }),
        })
        if (ctx.answer === undefined) {
          // The remote service proposes other times; the carry keeps its hold reference.
          const ask: ToolElicitation = toolElicitation(
            { message: '19:00 is full. Is 20:30 fine?', requestedSchema: { type: 'object' } },
            { hold: 'H-77' },
          )
          return ask
        }
        return { booked: ctx.carry, answer: ctx.answer }
      },
    }
    const restaurant = (model: ModelPort) =>
      defineAgent({
        name: 'restaurant',
        model,
        tools: [book],
        budget: { maxSteps: 3 },
        ids: sequentialIds('r-'),
      })

    const first = await restaurant(scriptedModel([callTool('book_table')]).model).run(
      'A table at 19:00.',
    ).result
    expect(first.state?.approvals).toEqual([
      {
        requestId: 'r-3',
        reason: 'book_table needs an answer',
        call: { callId: 'c1', name: 'book_table', input: '{}' },
        effect: 'external',
        elicitation: {
          message: '19:00 is full. Is 20:30 fine?',
          requestedSchema: { type: 'object' },
        },
        carry: { hold: 'H-77' },
      },
    ])

    const results = await resultsOf(
      restaurant(scriptedModel([say('Booked for 20:30.')]).model).run(undefined, {
        resume: JSON.parse(JSON.stringify(first.state)),
        approvals: { 'r-3': { answer: 'approved', content: { ok: true } } },
      }),
    )
    expect(seen).toEqual([
      { key: 'r-1:1:0' },
      { key: 'r-1:1:0', answer: { ok: true }, carry: { hold: 'H-77' } },
    ])
    expect(results).toEqual([
      {
        callId: 'c1',
        name: 'book_table',
        kind: 'value',
        output: { booked: { hold: 'H-77' }, answer: { ok: true } },
      },
    ])
  })

  it('given a plain object with the fields of an ask, when a tool returns it, then it is an ordinary value: only toolElicitation asks', async () => {
    const lookalike = { elicitation: whichSize, carry: null }
    expect(isToolElicitation(lookalike)).toBe(false)
    expect(isToolElicitation(toolElicitation(whichSize))).toBe(true)

    const echo: Tool = {
      name: 'echo',
      description: 'Return a stored form.',
      inputSchema: { type: 'object' },
      effect: 'read',
      execute: () => lookalike,
    }
    const run = defineAgent({
      name: 'forms',
      model: scriptedModel([callTool('echo'), say('Here it is.')]).model,
      tools: [echo],
      budget: { maxSteps: 2 },
    }).run('Show the form.')
    expect(await resultsOf(run)).toEqual([
      { callId: 'c1', name: 'echo', kind: 'value', output: lookalike },
    ])
    expect((await run.result).stopReason).toBe('end')
  })
})

// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: bound what a run may consume: its steps and its input and output tokens, counted from the
// usage each model call reports, and a caller's own quota applied in a beforeModel hook.
// Guide: docs/guides/core.md, "The steps" (6) and "Failure cases" (budget). lugos counts tokens
// and never computes money: a price is the caller's policy.

import {
  type AgentEvent,
  type Budget,
  defineAgent,
  type Middleware,
  type ModelPort,
  type ModelRequest,
  type ModelStreamPart,
  requestByteLength,
  type StepContext,
  type Tool,
  type Usage,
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

const echo: Tool = {
  name: 'echo',
  description: 'Echo the input.',
  inputSchema: { type: 'object' },
  effect: 'read',
  execute: (input) => input,
}

function nth(requests: readonly ModelRequest[], index: number): ModelRequest {
  const request = requests[index]
  if (request === undefined) throw new Error(`no model call ${index + 1}`)
  return request
}

/** A reply that asks for the echo tool and reports the given usage, or none. */
const toolTurn = (usage?: { inputTokens?: number; outputTokens?: number }): ModelStreamPart[] => [
  { type: 'tool-call', callId: 'c', name: 'echo', input: '{}' },
  usage === undefined
    ? { type: 'finish', finishReason: { unified: 'tool-calls' } }
    : { type: 'finish', finishReason: { unified: 'tool-calls' }, usage },
]
const textTurn = (text: string, inputTokens = 10, outputTokens = 5): ModelStreamPart[] => [
  { type: 'text-delta', delta: text },
  { type: 'finish', finishReason: { unified: 'stop' }, usage: { inputTokens, outputTokens } },
]

const usageOf = (events: readonly AgentEvent[]): Usage[] =>
  events.flatMap((event) => (event.type === 'usage' ? [event.usage] : []))

async function eventsOf(run: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of run) events.push(event)
  return events
}

describe('limit the tokens of a run', () => {
  it('given maxOutputTokens: 100, when model calls use 60 then 40 output tokens, then each request carries the output tokens left and the run ends with budget once none are left, without another model call; a single model call that reports more than maxOutputTokens ends the run with budget after it', async () => {
    const { model, requests } = scriptedModel([
      toolTurn({ inputTokens: 10, outputTokens: 60 }),
      toolTurn({ inputTokens: 10, outputTokens: 40 }),
      textTurn('never sent'),
    ])
    const budget: Budget = { maxSteps: 5, maxOutputTokens: 100 }
    const agent = defineAgent({ name: 'writer', model, tools: [echo], budget })

    const result = await agent.run('Write a long story.').result

    expect(requests.map((request) => request.maxOutputTokens)).toEqual([100, 40])
    expect(result.stopReason).toBe('budget')
    expect(result.usage).toEqual({ inputTokens: 20, outputTokens: 100 })

    // A model call may report more output tokens than were left: the run still counts them all,
    // and stops after that model call with budget, without a model call allowed below one token.
    const over = scriptedModel([toolTurn({ inputTokens: 10, outputTokens: 60 }), textTurn('never')])
    const small = defineAgent({
      name: 'writer',
      model: over.model,
      tools: [echo],
      budget: { maxSteps: 5, maxOutputTokens: 20 },
    })
    const overrun = await small.run('Write a long story.').result
    expect(over.requests.map((request) => request.maxOutputTokens)).toEqual([20])
    expect(overrun.stopReason).toBe('budget')
    expect(overrun.usage).toEqual({ inputTokens: 10, outputTokens: 60 })
  })

  it('given maxInputTokens equal to the request’s byte length, then one below it, when the run starts, then the first calls the model and the second ends with budget without calling it', async () => {
    const question = 'Où est ma commande ? 🚚'
    // The request the agent will send: its input bound is requestByteLength of this request.
    const planned = {
      messages: [{ role: 'user' as const, content: [{ type: 'text' as const, text: question }] }],
      tools: [],
      toolChoice: 'auto' as const,
      responseFormat: { type: 'text' as const },
    }
    const bound = requestByteLength(planned)

    const fits = scriptedModel([textTurn('Elle arrive jeudi.')])
    const exact = defineAgent({
      name: 'exact',
      model: fits.model,
      budget: { maxSteps: 1, maxInputTokens: bound },
    })
    expect((await exact.run(question).result).stopReason).toBe('end')
    expect(fits.requests).toHaveLength(1)
    expect(requestByteLength(nth(fits.requests, 0))).toBe(bound)

    const short = scriptedModel([textTurn('never sent')])
    const below = defineAgent({
      name: 'below',
      model: short.model,
      budget: { maxSteps: 1, maxInputTokens: bound - 1 },
    })
    expect((await below.run(question).result).stopReason).toBe('budget')
    expect(short.requests).toHaveLength(0)
  })

  it('given a request, when requestByteLength measures it, then it is the UTF-8 byte length of its JSON text without the signal', () => {
    const request: ModelRequest = {
      messages: [
        { role: 'system', content: 'Réponds en français.' },
        { role: 'user', content: [{ type: 'text', text: 'Bonjour 👋' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'Bonjour !' }] },
      ],
      tools: [{ name: 'echo', description: 'Écho.', inputSchema: { type: 'object' } }],
      toolChoice: 'auto',
      responseFormat: { type: 'text' },
      maxOutputTokens: 64,
      signal: new AbortController().signal,
    }
    const { signal: _, ...sent } = request
    const utf8 = new TextEncoder().encode(JSON.stringify(sent)).length

    expect(requestByteLength(request)).toBe(utf8)
    expect(requestByteLength({ ...sent, messages: [] })).toBe(
      new TextEncoder().encode(JSON.stringify({ ...sent, messages: [] })).length,
    )
  })

  it('given a model that reports no usage, or a count that is not a non-negative integer, when the model call ends, then the missing count is charged at its worst case and the usage is estimated, also in the run total', async () => {
    const { model, requests } = scriptedModel([
      toolTurn(),
      toolTurn({ inputTokens: -5, outputTokens: 3 }),
      textTurn('Done.', 10, 5),
    ])
    const agent = defineAgent({ name: 'opaque', model, tools: [echo], budget: { maxSteps: 3 } })

    const run = agent.run('Go.')
    const usage = usageOf(await eventsOf(run))
    const result = await run.result

    const firstInput = nth(requests, 0)
    const secondInput = nth(requests, 1)
    expect(usage).toEqual([
      // No usage: the input bound of the request, and the output tokens it allowed (none
      // without an output limit; with one, the tokens left, as the request's maxOutputTokens).
      { inputTokens: requestByteLength(firstInput), outputTokens: 0, estimated: true },
      // A negative input count is not trusted: its worst case replaces it.
      { inputTokens: requestByteLength(secondInput), outputTokens: 3, estimated: true },
      { inputTokens: 10, outputTokens: 5 },
    ])
    expect(result.usage.estimated).toBe(true)
    expect(result.usage.outputTokens).toBe(8)
  })

  it('given a model call that fails before its request was sent, and one that fails after, when the run handles them, then the first is not charged and the second is charged at its worst case before run.error', async () => {
    const failing = (requestSent?: boolean): ModelPort => ({
      id: 'test:failing',
      async *stream() {
        yield requestSent === undefined
          ? { type: 'error', error: new Error('connection reset') }
          : { type: 'error', error: new Error('connection refused'), requestSent }
      },
    })

    const unsent = defineAgent({
      name: 'unsent',
      model: failing(false),
      budget: { maxSteps: 1 },
    }).run('Hi')
    const unsentEvents = await eventsOf(unsent)
    expect(usageOf(unsentEvents)).toEqual([])
    expect((await unsent.result).usage).toEqual({ inputTokens: 0, outputTokens: 0 })
    expect(unsentEvents.at(-1)).toMatchObject({
      type: 'run.error',
      error: { message: 'connection refused' },
    })

    const sent = defineAgent({
      name: 'sent',
      model: failing(),
      budget: { maxSteps: 1, maxOutputTokens: 20 },
    }).run('Hi')
    const sentEvents = await eventsOf(sent)
    expect(sentEvents.slice(-2).map((event) => event.type)).toEqual(['usage', 'run.error'])
    expect(usageOf(sentEvents)[0]).toMatchObject({ outputTokens: 20, estimated: true })
  })

  it('given a caller quota in beforeModel that denies once 12 output tokens are used, when the run steps, then each hook sees the usage counted so far and the run ends with denied', async () => {
    const { model, requests } = scriptedModel([
      toolTurn({ inputTokens: 10, outputTokens: 7 }),
      toolTurn({ inputTokens: 20, outputTokens: 7 }),
      textTurn('never sent'),
    ])
    const seen: Usage[] = []
    const quota: Middleware<{ readonly quota: number }> = {
      beforeModel(ctx: StepContext<{ readonly quota: number }>) {
        seen.push(ctx.usage)
        return ctx.usage.outputTokens >= ctx.context.quota
          ? { kind: 'deny', reason: 'monthly quota reached' }
          : { kind: 'proceed' }
      },
    }
    const agent = defineAgent({
      name: 'metered',
      model,
      tools: [echo],
      middleware: [quota],
      budget: { maxSteps: 5 },
    })

    const run = agent.run('Go.', { context: { quota: 12 } })
    const events = await eventsOf(run)

    expect(seen).toEqual([
      { inputTokens: 0, outputTokens: 0 },
      { inputTokens: 10, outputTokens: 7 },
      { inputTokens: 30, outputTokens: 14 },
    ])
    expect(requests).toHaveLength(2)
    expect(events.slice(-2)).toEqual([
      {
        type: 'decision',
        hook: 'beforeModel',
        decision: { kind: 'deny', reason: 'monthly quota reached' },
      },
      { type: 'run.finished', stopReason: 'denied' },
    ])
    expect((await run.result).usage).toEqual({ inputTokens: 30, outputTokens: 14 })
  })
})

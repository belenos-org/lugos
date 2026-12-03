// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-CTX12 to FR-CTX14 (plan.md, M13; ADR 0016, section 7): compaction replaces the head of the
// planned messages, cut by whole chunks of steps, with the caller's summary in a user message,
// keeps every tool call with its result, removes provider data from the tail, memoises summaries
// and hands the summarizer's usage to the caller.
import {
  type AgentEvent,
  defineAgent,
  LugosConfigError,
  LugosError,
  type Message,
  type ModelRequest,
  type ModelStreamPart,
  type PrepareContext,
  type PreparedRequest,
  type ReportedUsage,
  type Tool,
} from '@lugos/core'
import { fakeModel, seededRandom } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { type CompactionOptions, compaction } from '../../src/index.ts'

const lookup: Tool = {
  name: 'lookup',
  description: 'Looks up a record.',
  inputSchema: { type: 'object' },
  effect: 'read',
  execute: (input) => `record ${JSON.stringify(input)}`,
}

/** Step `n` of a script: a reasoning record, then one tool call, or the final answer. */
const step = (n: number): ModelStreamPart[] => [
  { type: 'provider-data', source: 'test', data: { thought: `step ${n}` } },
  { type: 'tool-call', callId: `c${n}`, name: 'lookup', input: JSON.stringify({ n }) },
  {
    type: 'finish',
    finishReason: { unified: 'tool-calls' },
    usage: { inputTokens: 10, outputTokens: 2 },
  },
]
const answer: ModelStreamPart[] = [
  { type: 'text-delta', delta: 'Found it.' },
  {
    type: 'finish',
    finishReason: { unified: 'stop' },
    usage: { inputTokens: 10, outputTokens: 2 },
  },
]
const script = (steps: number) => [
  ...Array.from({ length: steps - 1 }, (_, i) => step(i + 1)),
  answer,
]

const assistants = (messages: readonly Message[]) =>
  messages.filter((message) => message.role === 'assistant').length

const withoutProviderData = (message: Message): Message =>
  message.role === 'assistant'
    ? { ...message, content: message.content.filter((part) => part.type !== 'provider-data') }
    : message

async function run(
  steps: number,
  memo: CompactionOptions['memo'] | undefined,
  options?: Partial<CompactionOptions>,
) {
  const model = fakeModel(script(steps))
  const agent = defineAgent({
    name: 'researcher',
    instructions: 'Find the record.',
    model,
    tools: [lookup],
    middleware:
      memo === undefined
        ? []
        : [
            compaction({
              trigger: () => true,
              summarize: async () => ({ text: 'summary' }),
              keepSteps: 2,
              chunkSteps: 3,
              memo,
              ...options,
            }),
          ],
    budget: { maxSteps: steps },
  })
  const handle = agent.run('Find the order.')
  const events: AgentEvent[] = []
  for await (const event of handle) events.push(event)
  return { requests: model.requests, events, result: await handle.result }
}

const summary = (text: string): Message => ({ role: 'user', content: [{ type: 'text', text }] })

describe('compaction', () => {
  it('FR-CTX12: given compaction with a trigger false for 4 steps then true, keepSteps 2, chunkSteps 3, a counting summarize and a Map memo, assistant messages carrying provider data, then two namespaces sharing one memo, when a run of 10 steps is made and then a second run with the same memo and transcript, then the requests are unchanged while the trigger is false or the head is empty, then [system, summary, …tail] with the head cut at floor((S − 2) / 3) × 3 units, no provider data in the tail, the summarizer called only when the head grows, the prefix identical between moves, no summarizer call in the second run, and one summary per namespace', async () => {
    const baseline = (await run(10, undefined)).requests
    const heads: (readonly Message[])[] = []
    const memo = new Map<string, string>()
    const options: Partial<CompactionOptions> = {
      trigger: (view) => assistants(view.messages) >= 4,
      summarize: async (head) => {
        heads.push(head)
        return { text: `summary ${heads.length}` }
      },
    }
    const { requests, result } = await run(10, memo, options)
    expect(result.stopReason).toBe('end')
    expect(requests).toHaveLength(10)

    for (const [index, request] of requests.entries()) {
      const planned = baseline[index]?.messages ?? []
      const units = assistants(planned)
      const head = Math.floor((units - 2) / 3) * 3
      if (units < 4 || head <= 0) {
        expect(request.messages, `request ${index + 1}`).toEqual(planned)
        continue
      }
      const starts = planned.flatMap((message, at) => (message.role === 'assistant' ? [at] : []))
      const cut = starts[head] ?? -1
      const text = head === 3 ? 'summary 1' : 'summary 2'
      expect(request.messages, `request ${index + 1}`).toEqual([
        planned[0],
        summary(text),
        ...planned.slice(cut).map(withoutProviderData),
      ])
      expect(request.tools).toEqual(baseline[index]?.tools)
    }
    // The summarizer receives the head without the system message, and runs when it grows.
    expect(heads.map((head) => head.length)).toEqual([7, 13])
    expect(heads[0]?.[0]).toEqual(summary('Find the order.'))
    expect(heads.flat().some((message) => message.role === 'system')).toBe(false)
    // Between two moves of the cut, each request starts with the previous one.
    for (const index of [6, 7, 9]) {
      const previous = requests[index - 1]?.messages ?? []
      expect(requests[index]?.messages.slice(0, previous.length)).toEqual(previous)
    }

    // The same transcript with the same memo calls no summarizer.
    const again = await run(10, memo, options)
    expect(heads).toHaveLength(2)
    expect(again.requests.map((request) => request.messages)).toEqual(
      requests.map((request) => request.messages),
    )

    // Two namespaces sharing one memo get their own summaries.
    const shared = new Map<string, string>()
    const named = (namespace: string): Partial<CompactionOptions> => ({
      namespace,
      summarize: async () => ({ text: `${namespace} summary` }),
    })
    const first = await run(6, shared, named('tickets'))
    const second = await run(6, shared, named('orders'))
    expect(first.requests[5]?.messages[1]).toEqual(summary('tickets summary'))
    expect(second.requests[5]?.messages[1]).toEqual(summary('orders summary'))
    expect(shared.size).toBe(2)
  })

  it('FR-CTX13: given 200 transcripts generated with seededRandom(1314), with zero to four tool calls per step, provider data, guide feedback and conversation history, and random keepSteps and chunkSteps, when compaction prepares each with a trigger always true, then every tool call has its result after it and every result follows its call, the summary is a user message right after the system message, no later message holds provider data, and the last assistant message equals the transcript’s without its provider data', async () => {
    const random = seededRandom(1314)
    const text = (role: 'user', value: string): Message => ({
      role,
      content: [{ type: 'text', text: value }],
    })
    for (let index = 0; index < 200; index++) {
      const keepSteps = random.int(1, 4)
      const chunkSteps = random.int(1, 4)
      const messages: Message[] = [{ role: 'system', content: 'Be brief.' }]
      for (let turn = random.int(0, 2); turn > 0; turn--) {
        messages.push(text('user', `history question ${turn}`))
        messages.push({ role: 'assistant', content: [{ type: 'text', text: `answer ${turn}` }] })
      }
      messages.push(text('user', 'The task.'))
      const steps = keepSteps + chunkSteps + random.int(0, 5)
      for (let n = 0; n < steps; n++) {
        const calls = random.int(0, 4)
        const content: Extract<Message, { role: 'assistant' }>['content'][number][] = []
        if (random.next() < 0.7) {
          content.push({ type: 'provider-data', source: 'p', data: { step: n } })
        }
        if (calls === 0 || random.next() < 0.5) content.push({ type: 'text', text: `step ${n}` })
        for (let call = 0; call < calls; call++) {
          content.push({ type: 'tool-call', callId: `${n}.${call}`, name: 't', input: '{}' })
        }
        messages.push({ role: 'assistant', content })
        if (calls > 0) {
          messages.push({
            role: 'tool',
            content: Array.from({ length: calls }, (_, call) => ({
              type: 'tool-result' as const,
              callId: `${n}.${call}`,
              name: 't',
              kind: 'value' as const,
              output: `result ${n}.${call}`,
            })),
          })
        }
        if (random.next() < 0.2) messages.push(text('user', `guide ${n}`))
      }

      const middleware = compaction({
        trigger: () => true,
        summarize: async () => ({ text: `summary ${index}` }),
        keepSteps,
        chunkSteps,
        memo: new Map(),
      })
      const ctx: PrepareContext = {
        runId: `run-${index}`,
        step: steps + 1,
        messages,
        usage: { inputTokens: 0, outputTokens: 0 },
        context: undefined,
        signal: new AbortController().signal,
      }
      const prepared = await middleware.prepareModel?.(ctx, { messages, tools: [] })
      const sent = prepared?.messages ?? []
      const where = `case ${index} (keepSteps ${keepSteps}, chunkSteps ${chunkSteps})`

      const calls = new Map<string, number>()
      const results = new Map<string, number>()
      for (const [at, message] of sent.entries()) {
        if (message.role === 'system') continue
        for (const part of message.content) {
          if (part.type === 'tool-call') calls.set(part.callId, at)
          if (part.type === 'tool-result') results.set(part.callId, at)
        }
      }
      for (const [id, at] of calls) expect(results.get(id), where).toBeGreaterThan(at)
      for (const [id, at] of results) expect(calls.get(id), where).toBeLessThan(at)
      expect(sent[0], where).toEqual(messages[0])
      expect(sent[1], where).toEqual(text('user', `summary ${index}`))
      const later = sent.slice(2).flatMap((m) => (m.role === 'system' ? [] : [...m.content]))
      expect(
        later.some((part) => part.type === 'provider-data'),
        where,
      ).toBe(false)
      const last = (list: readonly Message[]) => list.findLast((m) => m.role === 'assistant')
      const original = last(messages)
      expect(last(sent), where).toEqual(original && withoutProviderData(original))
    }
  })

  it("FR-CTX14: given a summarize that returns usage with an onUsage, the same without onUsage, a memo hit, a summarize that throws, and keepSteps 0, chunkSteps 1.5 or no memo, when each runs or is built, then onUsage receives the usage once with that step's hook context and no usage event or RunResult.usage carries it, the run is unchanged without onUsage, a memo hit calls neither, the throw ends the run with its error, and the invalid options throw LugosConfigError", async () => {
    const reported: { usage: ReportedUsage; step: number; runId: string }[] = []
    let summaries = 0
    const summarizedAt: { step: number; runId: string }[] = []
    const memo = new Map<string, string>()
    const options = (onUsage?: CompactionOptions['onUsage']): Partial<CompactionOptions> => ({
      keepSteps: 1,
      chunkSteps: 1,
      summarize: async (_head, ctx) => {
        summaries++
        summarizedAt.push({ step: ctx.step, runId: ctx.runId })
        return { text: 'summary', usage: { inputTokens: 50, outputTokens: 10 } }
      },
      ...(onUsage && { onUsage }),
    })
    const onUsage: CompactionOptions['onUsage'] = (usage, ctx) => {
      reported.push({ usage, step: ctx.step, runId: ctx.runId })
    }

    const counted = await run(3, memo, options(onUsage))
    const runId = counted.events.find((event) => event.type === 'run.started')
    expect(reported).toEqual([
      {
        usage: { inputTokens: 50, outputTokens: 10 },
        step: 3,
        runId: runId?.type === 'run.started' ? runId.runId : '',
      },
    ])
    const charged = counted.events.flatMap((event) => (event.type === 'usage' ? [event.usage] : []))
    expect(charged).toEqual([
      { inputTokens: 10, outputTokens: 2 },
      { inputTokens: 10, outputTokens: 2 },
      { inputTokens: 10, outputTokens: 2 },
    ])
    expect(counted.result.usage).toEqual({ inputTokens: 30, outputTokens: 6 })
    // The summarizer receives the hook context of that step too.
    expect(summarizedAt).toEqual([{ step: 3, runId: reported[0]?.runId }])

    // Without onUsage, the run is the same.
    const silent = await run(3, new Map(), options())
    const strip = (requests: readonly ModelRequest[]): PreparedRequest[] =>
      requests.map(({ messages, tools }) => ({ messages, tools }))
    expect(strip(silent.requests)).toEqual(strip(counted.requests))
    expect(silent.result).toEqual(counted.result)
    expect(summaries).toBe(2)

    // A memo hit calls neither the summarizer nor onUsage.
    await run(3, memo, options(onUsage))
    expect(summaries).toBe(2)
    expect(reported).toHaveLength(1)

    // A summarizer that throws ends the run with its error.
    const failed = await run(3, new Map(), {
      keepSteps: 1,
      chunkSteps: 1,
      summarize: async () => {
        throw new LugosError('summary_failed', 'the summarizer is down')
      },
    })
    expect(failed.result.error?.code).toBe('summary_failed')
    expect(failed.result.stopReason).toBeUndefined()

    const valid: CompactionOptions = {
      trigger: () => true,
      summarize: async () => ({ text: 'summary' }),
      keepSteps: 2,
      chunkSteps: 3,
      memo: new Map(),
    }
    expect(() => compaction({ ...valid, keepSteps: 0 })).toThrow(LugosConfigError)
    expect(() => compaction({ ...valid, chunkSteps: 1.5 })).toThrow(LugosConfigError)
    // @ts-expect-error: memo is required.
    expect(() => compaction({ ...valid, memo: undefined })).toThrow(LugosConfigError)
  })
})

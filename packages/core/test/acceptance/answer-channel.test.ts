// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The answer channel (ADR 0007, section 1): tool choice, the end tool and tool-only mode.
import { describe, expect, it } from 'vitest'
import type {
  AgentConfig,
  AgentEvent,
  Decision,
  Middleware,
  ModelStreamPart,
  SerializedRunState,
  Tool,
  ToolChoice,
} from '../../src/index.ts'
import { defineAgent, LugosConfigError } from '../../src/index.ts'
import {
  deferred,
  fixedClock,
  schema,
  scriptedModel,
  sequentialIds,
  textTurn,
  toolTurn,
} from '../support/scripted-model.ts'

type Turns = readonly (readonly ModelStreamPart[])[]
type Card = { readonly text: string }

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = []
  for await (const event of events) seen.push(event)
  return seen
}

const isCard = (value: unknown): Card | undefined =>
  typeof value === 'object' && value !== null && 'text' in value && typeof value.text === 'string'
    ? { text: value.text }
    : undefined

/** The tools of the answer channel: `search`, `answer` (which may need approval) and `publish`. */
function toolbox(
  answerNeedsApproval: Tool<Card>['needsApproval'] = false,
  beforeFirst?: Promise<void>,
  onSecond?: () => void,
) {
  const ran: string[] = []
  const search: Tool = {
    name: 'search',
    description: 'Searches.',
    inputSchema: { type: 'object' },
    effect: 'read',
    execute: () => {
      ran.push('search')
      return { passages: ['p1'] }
    },
  }
  const answer: Tool<Card> = {
    name: 'answer',
    description: 'Answers with a card.',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
    validate: schema(isCard, 'text must be a string'),
    effect: 'read',
    needsApproval: answerNeedsApproval,
    execute: async (input) => {
      ran.push(`answer:${input.text}`)
      if (input.text === 'first' && beforeFirst) await beforeFirst
      if (input.text === 'second') onSecond?.()
      return { card: input.text }
    },
  }
  const publish: Tool = {
    name: 'publish',
    description: 'Publishes.',
    inputSchema: { type: 'object' },
    effect: 'external',
    needsApproval: true,
    execute: () => {
      ran.push('publish')
      return 'published'
    },
  }
  return { ran, tools: [search, answer, publish] }
}

type Options = Partial<Pick<AgentConfig, 'toolChoice' | 'streamText' | 'middleware'>> & {
  /** Without an end tool: the run ends with text. */
  readonly textMode?: boolean
  readonly maxSteps?: number
  readonly answerNeedsApproval?: Tool<Card>['needsApproval']
  readonly beforeFirst?: Promise<void>
  readonly onSecond?: () => void
}

/** An agent over a scripted model; `endOn: 'answer'` unless the options say otherwise. */
function answering(turns: Turns, options: Options = {}) {
  const { maxSteps = 4, answerNeedsApproval, beforeFirst, onSecond, textMode, ...config } = options
  const model = scriptedModel(turns)
  const { ran, tools } = toolbox(answerNeedsApproval, beforeFirst, onSecond)
  const common = { name: 'reader', model, tools, budget: { maxSteps }, clock: fixedClock() }
  const ids = sequentialIds()
  const agent = textMode
    ? defineAgent({ ...common, ids, ...config })
    : defineAgent({ ...common, ids, endOn: 'answer', ...config })
  return { agent, model, ran }
}

const call = (callId: string, name: string, input: string) =>
  [callId, name, input] as readonly [string, string, string]
const withText = (text: string, turn: readonly ModelStreamPart[]): ModelStreamPart[] => [
  { type: 'text-delta', delta: text },
  ...turn,
]
const searchTurn = withText('Let me look.', toolTurn([call('c1', 'search', '{}')]))
const answerTurn = (text: string, callId = 'c2') =>
  withText('Here it is.', toolTurn([call(callId, 'answer', JSON.stringify({ text }))]))

const deltas = (events: readonly AgentEvent[]) => events.filter((e) => e.type === 'text.delta')
const ends = (events: readonly AgentEvent[]) =>
  events.filter((e) => e.type === 'run.finished' || e.type === 'run.error')
const toolResultsOf = (request: { readonly messages: readonly unknown[] } | undefined) =>
  JSON.stringify(request?.messages.at(-1))

describe('the answer channel', () => {
  it("FR-TC1: given an agent with a search and an answer tool without toolChoice, with endOn: 'answer' and no toolChoice, with endOn and toolChoice: 'auto', and with endOn and a named choice of answer, when each runs a script that calls search then answer, then every ModelRequest has toolChoice 'auto', 'required', 'auto' and the named choice respectively", async () => {
    const named: ToolChoice = { type: 'tool', name: 'answer' }
    const cases: readonly [Options, ToolChoice, Turns][] = [
      [{ textMode: true }, 'auto', [searchTurn, answerTurn('done'), textTurn(['Done.'])]],
      [{}, 'required', [searchTurn, answerTurn('done')]],
      [{ toolChoice: 'auto' }, 'auto', [searchTurn, answerTurn('done')]],
      [{ toolChoice: named }, named, [searchTurn, answerTurn('done')]],
    ]
    for (const [options, expected, turns] of cases) {
      const { agent, model } = answering(turns, options)
      const result = await agent.run('What is lugos?').result
      expect(result.stopReason).toBe('end')
      expect(model.requests).toHaveLength(turns.length)
      for (const request of model.requests) expect(request.toolChoice).toEqual(expected)
    }
  })

  it("FR-TC2: given toolChoice: 'required' without endOn, a named choice without endOn, endOn with a named choice of search, endOn naming an unknown tool, endOn with output, endOn with toolChoice: 'none' and endOn with streamText: 'live', then endOn with streamText omitted and 'held', when defineAgent is called, then the first seven throw LugosConfigError naming the offending option with no model call, and the last two build and emit no text.delta", async () => {
    const model = scriptedModel([])
    const { tools } = toolbox()
    const base = { name: 'reader', model, tools, budget: { maxSteps: 2 } }
    const output = { schema: { type: 'object' }, validate: schema(isCard, 'not a card') }
    const refused: readonly [string, () => unknown][] = [
      ['toolChoice', () => defineAgent({ ...base, toolChoice: 'required' })],
      ['toolChoice', () => defineAgent({ ...base, toolChoice: { type: 'tool', name: 'answer' } })],
      [
        'toolChoice',
        () =>
          defineAgent({ ...base, endOn: 'answer', toolChoice: { type: 'tool', name: 'search' } }),
      ],
      ['endOn', () => defineAgent({ ...base, endOn: 'reply' })],
      // @ts-expect-error an end tool and a structured output exclude each other
      ['output', () => defineAgent({ ...base, endOn: 'answer', output })],
      ['toolChoice', () => defineAgent({ ...base, endOn: 'answer', toolChoice: 'none' })],
      ['streamText', () => defineAgent({ ...base, endOn: 'answer', streamText: 'live' })],
    ]
    for (const [option, build] of refused) {
      expect(build).toThrow(LugosConfigError)
      expect(build).toThrow(option)
    }
    expect(model.requests).toHaveLength(0)

    for (const streamText of [undefined, 'held'] as const) {
      const { agent } = answering([answerTurn('done')], streamText ? { streamText } : {})
      const events = await collect(agent.run('Answer.'))
      expect(deltas(events)).toEqual([])
      expect(events.at(-1)).toEqual({
        type: 'run.finished',
        stopReason: 'end',
        output: { card: 'done' },
      })
    }
  })

  it("FR-TC3: given endOn: 'answer', search and an answer tool with an output schema, and variants with maxSteps: 2, a double answer call, an answer edited on approval and a batch with a publish needing approval resumed after a JSON round trip, when each runs, then each ends with end and the answer tool's value as output, with no extra model call and no text.delta", async () => {
    const main = answering([searchTurn, answerTurn('main')])
    const run = main.agent.run('What is lugos?')
    const events = await collect(run)
    expect(main.model.requests).toHaveLength(2)
    expect(ends(events)).toEqual([
      { type: 'run.finished', stopReason: 'end', output: { card: 'main' } },
    ])
    expect((await run.result).output).toEqual({ card: 'main' })
    expect(deltas(events)).toEqual([])

    const short = answering([searchTurn, answerTurn('last step')], { maxSteps: 2 })
    expect(await short.agent.run('Quick.').result).toMatchObject({
      stopReason: 'end',
      output: { card: 'last step' },
    })

    const second = deferred()
    const twice = answering(
      [
        toolTurn([
          call('c1', 'answer', '{"text":"first"}'),
          call('c2', 'answer', '{"text":"second"}'),
        ]),
      ],
      { beforeFirst: second.promise, onSecond: second.resolve },
    )
    const doubled = await twice.agent.run('Twice.').result
    expect(twice.ran).toEqual(['answer:first', 'answer:second'])
    expect(doubled).toMatchObject({ stopReason: 'end', output: { card: 'second' } })

    const edited = answering([answerTurn('draft', 'c1')], { answerNeedsApproval: true })
    const { stopReason, state } = await edited.agent.run('Draft.').result
    expect(stopReason).toBe('interrupted')
    if (state === undefined) throw new Error('an interrupted run carries its state')
    const approvals = {
      [state.approvals[0]?.requestId ?? '']: { answer: 'approved', input: { text: 'final' } },
    } as const
    const resumed = await edited.agent.run(undefined, { resume: state, approvals }).result
    expect(resumed).toMatchObject({ stopReason: 'end', output: { card: 'final' } })
    expect(edited.model.requests).toHaveLength(1)

    const batch = answering([
      toolTurn([call('c1', 'answer', '{"text":"batched"}'), call('c2', 'publish', '{}')]),
    ])
    const paused = await batch.agent.run('Publish.').result
    const saved: SerializedRunState = JSON.parse(JSON.stringify(paused.state))
    expect(saved.endOutput).toEqual({ value: { card: 'batched' } })
    const publishId = saved.approvals[0]?.requestId ?? ''
    for (const answer of ['approved', 'denied'] as const) {
      const after = await collect(
        batch.agent.run(undefined, { resume: saved, approvals: { [publishId]: { answer } } }),
      )
      expect(ends(after)).toEqual([
        { type: 'run.finished', stopReason: 'end', output: { card: 'batched' } },
      ])
      expect(deltas(after)).toEqual([])
    }
    expect(batch.model.requests).toHaveLength(1)
    expect(batch.ran).toEqual(['answer:batched', 'publish'])
  })

  it("FR-TC4: given endOn: 'answer' with a first answer refused by its schema, denied by afterTool, guided by afterTool or guided by beforeTool, and a later valid answer every hook lets through, when they run, then the first result goes back to the model, no output is a feedback or a reason, and each ends with end only after the later valid answer", async () => {
    /** A middleware whose hook decides `first` on its first consultation, then proceeds. */
    const once = (hook: 'beforeTool' | 'afterTool', first: Decision): Middleware => {
      let consulted = 0
      const decide = (): Decision => (++consulted === 1 ? first : { kind: 'proceed' })
      return { [hook]: decide }
    }
    const cases: readonly [string, Options, string, string][] = [
      ['schema', {}, '{"text":3}', 'input_invalid'],
      [
        'afterTool deny',
        { middleware: [once('afterTool', { kind: 'deny', reason: 'R-deny' })] },
        '{"text":"early"}',
        'R-deny',
      ],
      [
        'afterTool guide',
        { middleware: [once('afterTool', { kind: 'guide', feedback: 'F-after' })] },
        '{"text":"early"}',
        'F-after',
      ],
      [
        'beforeTool guide',
        { middleware: [once('beforeTool', { kind: 'guide', feedback: 'F-before' })] },
        '{"text":"early"}',
        'F-before',
      ],
    ]
    for (const [label, options, input, mark] of cases) {
      const { agent, model } = answering(
        [toolTurn([call('c1', 'answer', input)]), answerTurn('late')],
        options,
      )
      const result = await agent.run(label).result
      expect(model.requests).toHaveLength(2)
      expect(toolResultsOf(model.requests[1])).toContain(mark)
      expect(result).toMatchObject({ stopReason: 'end', output: { card: 'late' } })
    }
  })

  it("FR-TC5: given endOn: 'answer' and a complete reply holding text and no tool call, with no middleware and with an afterModel middleware that proceeds, when it runs, then no text.delta is emitted, the usage event comes before run.error tool_call_missing, no tool runs and RunResult.output is undefined", async () => {
    const proceeding: Middleware = { afterModel: () => ({ kind: 'proceed' }) }
    for (const middleware of [[], [proceeding]]) {
      const { agent, ran } = answering([textTurn(['The answer ', 'is 42.'])], { middleware })
      const run = agent.run('What is the answer?')
      const events = await collect(run)
      expect(deltas(events)).toEqual([])
      const types = events.map((event) => event.type)
      expect(types.slice(-2)).toEqual(['usage', 'run.error'])
      expect(events.at(-1)).toMatchObject({ error: { code: 'tool_call_missing' } })
      expect(types).not.toContain('tool.call')
      expect(ran).toEqual([])
      const result = await run.result
      expect(result.output).toBeUndefined()
      expect(result.error?.code).toBe('tool_call_missing')
    }
  })

  it("FR-TC6: given endOn: 'answer', a model that first replies with text only then calls answer, and an afterModel middleware that guides any reply without tool calls, when it runs, then no text.delta is emitted, the second request holds the feedback and not the first reply's text, and the run ends with end and the answer value", async () => {
    const guide: Middleware = {
      afterModel: (_ctx, reply) =>
        reply.content.some((part) => part.type === 'tool-call')
          ? { kind: 'proceed' }
          : { kind: 'guide', feedback: 'Call the answer tool.' },
    }
    const { agent, model } = answering([textTurn(['SENTINEL prose']), answerTurn('card')], {
      middleware: [guide],
    })
    const events = await collect(agent.run('Answer.'))
    expect(deltas(events)).toEqual([])
    const second = JSON.stringify(model.requests[1]?.messages)
    expect(second).toContain('Call the answer tool.')
    expect(second).not.toContain('SENTINEL')
    expect(events.at(-1)).toEqual({
      type: 'run.finished',
      stopReason: 'end',
      output: { card: 'card' },
    })
  })

  it('keeps reply order across a resume: an end tool call approved later wins over an earlier one, not over a guided one (Regression: M4 T2b, 307b7dc)', async () => {
    const guideThird: Middleware = {
      beforeTool: (_ctx, call) =>
        call.callId === 'c3' ? { kind: 'guide', feedback: 'Not now.' } : { kind: 'proceed' },
    }
    const { agent } = answering(
      [
        toolTurn([
          call('c1', 'answer', '{"text":"early"}'),
          call('c2', 'answer', '{"text":"approved"}'),
          call('c3', 'answer', '{"text":"guided"}'),
        ]),
      ],
      {
        answerNeedsApproval: (input: Card) => input.text === 'approved',
        middleware: [guideThird],
      },
    )
    const paused = await agent.run('Three answers.').result
    const saved: SerializedRunState = JSON.parse(JSON.stringify(paused.state))
    expect(saved.endOutput).toEqual({ value: { card: 'early' } })
    const approvals = { [saved.approvals[0]?.requestId ?? '']: { answer: 'approved' } } as const
    const resumed = await agent.run(undefined, { resume: saved, approvals }).result
    expect(resumed).toMatchObject({ stopReason: 'end', output: { card: 'approved' } })
  })
})

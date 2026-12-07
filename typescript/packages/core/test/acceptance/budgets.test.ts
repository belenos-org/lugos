// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import { describe, expect, it } from 'vitest'
import type {
  AgentEvent,
  Budget,
  Message,
  Middleware,
  ModelPort,
  ModelRequest,
  ModelStreamPart,
  ReportedUsage,
  StopReason,
  Tool,
  Usage,
} from '../../src/index.ts'
import { defineAgent, requestByteLength } from '../../src/index.ts'
import type { ScriptedModel } from '../support/scripted-model.ts'
import { fixedClock, scriptedModel, sequentialIds, textTurn } from '../support/scripted-model.ts'
import { seeded } from '../support/seeded.ts'

const settings = () => ({ clock: fixedClock(), ids: sequentialIds() })
const user: Message = { role: 'user', content: [{ type: 'text', text: 'Go' }] }
const spec = { name: 'look', description: 'Looks.', inputSchema: { type: 'object' } }
const look: Tool = { ...spec, effect: 'read', execute: () => 'seen' }

/** A reply that calls `look`, with the given usage or none. */
function lookTurn(callId: string, usage?: ReportedUsage): ModelStreamPart[] {
  const finishReason = { unified: 'tool-calls' as const }
  return [
    { type: 'tool-call', callId, name: 'look', input: '{}' },
    usage ? { type: 'finish', finishReason, usage } : { type: 'finish', finishReason },
  ]
}

/** The input bound of a request: its byte length without the signal and the output bound. */
function inputBound({ signal: _, maxOutputTokens: __, ...request }: ModelRequest): number {
  return requestByteLength(request)
}

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = []
  for await (const event of events) seen.push(event)
  return seen
}

describe('budgets', () => {
  it('FR-B1: given maxOutputTokens: 100 with 60 already used, when the next request is built, then its maxOutputTokens is 40, and with 100 used the run ends with budget and the model is not called', async () => {
    const used60 = scriptedModel([
      lookTurn('c1', { inputTokens: 10, outputTokens: 60 }),
      textTurn(['ok'], 10, 5),
    ])
    const budget = { maxSteps: 5, maxOutputTokens: 100 }
    const agent = (model: ModelPort) =>
      defineAgent({ name: 'a', model, tools: [look], budget, ...settings() })

    const first = await agent(used60).run('Go').result
    expect(used60.requests.map((request) => request.maxOutputTokens)).toEqual([100, 40])
    expect(first.stopReason).toBe('end')

    const used100 = scriptedModel([
      lookTurn('c1', { inputTokens: 10, outputTokens: 100 }),
      textTurn(['never']),
    ])
    const second = await agent(used100).run('Go').result
    expect(used100.requests).toHaveLength(1)
    expect(second.stopReason).toBe('budget')
  })

  it('FR-B2: given maxInputTokens equal to requestByteLength(request), then 1 below it, when the step starts, then equal calls the model, and one below ends the run with budget without calling the model', async () => {
    const bound = requestByteLength({
      messages: [user],
      tools: [],
      toolChoice: 'auto',
      responseFormat: { type: 'text' },
    })
    const run = async (maxInputTokens: number) => {
      const model = scriptedModel([textTurn(['ok'], 10, 1)])
      const budget = { maxSteps: 1, maxInputTokens }
      const events = await collect(
        defineAgent({ name: 'a', model, budget, ...settings() }).run('Go'),
      )
      return { model, events }
    }

    const equal = await run(bound)
    expect(equal.model.requests).toHaveLength(1)
    expect(equal.model.requests.map(requestByteLength)).toEqual([bound])
    expect(equal.events.at(-1)).toEqual({ type: 'run.finished', stopReason: 'end', output: 'ok' })

    const below = await run(bound - 1)
    expect(below.model.requests).toHaveLength(0)
    expect(below.events).toEqual([
      { type: 'run.started', runId: 'id-1', agent: 'a', model: 'test:scripted' },
      { type: 'run.finished', stopReason: 'budget' },
    ])
  })

  it('FR-B3: given a caller quota policy in beforeModel that denies once the usage in its hook context reaches a threshold, when the run steps, then each hook context carries the usage of the usage events before it, the model call past the threshold is not made, and the run ends with denied', async () => {
    const model = scriptedModel([
      lookTurn('c1', { inputTokens: 10, outputTokens: 30 }),
      lookTurn('c2'),
      textTurn(['never']),
    ])
    const seen: Usage[] = []
    // The caller's policy: here a token quota; a money cap multiplies the counts by its own prices.
    const quota: Middleware = {
      beforeModel: ({ usage }) => {
        seen.push(usage)
        return usage.outputTokens >= 50
          ? { kind: 'deny', reason: 'quota reached' }
          : { kind: 'proceed' }
      },
    }
    const agent = defineAgent({
      name: 'a',
      model,
      tools: [look],
      middleware: [quota],
      budget: { maxSteps: 5, maxOutputTokens: 100 },
      ...settings(),
    })

    const run = agent.run('Go')
    const events = await collect(run)

    expect(seen.slice(0, 2)).toEqual([
      { inputTokens: 0, outputTokens: 0 },
      { inputTokens: 10, outputTokens: 30 },
    ])
    const usages = events.flatMap((event) => (event.type === 'usage' ? [event.usage] : []))
    const unreported = model.requests[1]
    if (unreported === undefined) throw new Error('the second model call was not made')
    expect(usages).toEqual([
      { inputTokens: 10, outputTokens: 30 },
      { inputTokens: inputBound(unreported), outputTokens: 70, estimated: true },
    ])
    expect(seen).toEqual([
      { inputTokens: 0, outputTokens: 0 },
      { inputTokens: 10, outputTokens: 30 },
      { inputTokens: 10 + inputBound(unreported), outputTokens: 100, estimated: true },
    ])
    expect(model.requests).toHaveLength(2)
    expect(events.slice(-2)).toEqual([
      {
        type: 'decision',
        hook: 'beforeModel',
        decision: { kind: 'deny', reason: 'quota reached' },
      },
      { type: 'run.finished', stopReason: 'denied' },
    ])
    expect((await run.result).usage).toEqual(seen.at(-1))
  })

  it('FR-B4: given any model, when each model call ends, then a usage event carries its tokens and RunResult.usage is their sum', async () => {
    const model = scriptedModel([
      lookTurn('c1', { inputTokens: 10, outputTokens: 5 }),
      textTurn(['ok'], 20, 7),
    ])
    const agent = defineAgent({
      name: 'a',
      model,
      tools: [look],
      budget: { maxSteps: 2 },
      ...settings(),
    })

    const run = agent.run('Go')
    const events = await collect(run)

    expect(events.filter((event) => event.type === 'usage')).toEqual([
      { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
      { type: 'usage', usage: { inputTokens: 20, outputTokens: 7 } },
    ])
    expect(await run.result).toEqual({
      output: 'ok',
      usage: { inputTokens: 30, outputTokens: 12 },
      stopReason: 'end',
    })
  })

  it('FR-B4: given any model, when a model call fails after it was sent, then a usage event with its worst case precedes run.error', async () => {
    const failing: ModelPort & { readonly requests: ModelRequest[] } = {
      id: 'test:failing',
      requests: [],
      async *stream(request) {
        failing.requests.push(request)
        yield { type: 'text-delta', delta: 'Hel' }
        throw new Error('connection reset')
      },
    }
    const errorPart = scriptedModel([[{ type: 'error', error: new Error('cut') }]])
    const runWith = async (model: ModelPort) =>
      collect(
        defineAgent({
          name: 'a',
          model,
          budget: { maxSteps: 1, maxOutputTokens: 50 },
          ...settings(),
        }).run('Go'),
      )

    for (const [model, events] of [
      [failing, await runWith(failing)],
      [errorPart, await runWith(errorPart)],
    ] as const) {
      const sent = model.requests[0]
      if (sent === undefined) throw new Error('the model was not called')
      const usage = { inputTokens: inputBound(sent), outputTokens: 50, estimated: true }
      expect(events.slice(-2).map((event) => event.type)).toEqual(['usage', 'run.error'])
      expect(events.filter((event) => event.type === 'usage')).toEqual([{ type: 'usage', usage }])
    }

    // A failure before any model call charges nothing.
    const unused = scriptedModel([textTurn(['never'])])
    const refused = await collect(
      defineAgent({
        name: 'a',
        model: unused,
        middleware: [
          {
            beforeModel: () => {
              throw new Error('hook failed')
            },
          },
        ],
        budget: { maxSteps: 1 },
        ...settings(),
      }).run('Go'),
    )
    expect(unused.requests).toHaveLength(0)
    expect(refused.some((event) => event.type === 'usage')).toBe(false)
    expect(refused.at(-1)?.type).toBe('run.error')
  })

  it('FR-B7: given a model port whose error part carries requestSent: false, and one without the flag, when the model call fails, then the first charges nothing and emits no usage event; the second is charged at its worst case before run.error', async () => {
    const unsent = new Error('no credential')
    const notSent = scriptedModel([[{ type: 'error', error: unsent, requestSent: false }]])
    const rejected: ModelPort = {
      id: 'test:rejected',
      // biome-ignore lint/correctness/useYield: it rejects before its first part
      async *stream() {
        throw Object.assign(new Error('no credential'), { requestSent: false })
      },
    }
    const sent = scriptedModel([[{ type: 'error', error: new Error('cut') }]])
    const runWith = async (model: ModelPort) => {
      const run = defineAgent({
        name: 'a',
        model,
        budget: { maxSteps: 1, maxOutputTokens: 50 },
        ...settings(),
      }).run('Go')
      return { events: await collect(run), result: await run.result }
    }

    for (const model of [notSent, rejected]) {
      const { events, result } = await runWith(model)
      expect(events.map((event) => event.type)).toEqual([
        'run.started',
        'step.started',
        'run.error',
      ])
      expect(result.usage).toEqual({ inputTokens: 0, outputTokens: 0 })
    }

    const throwing: ModelPort = {
      id: 'test:throwing',
      stream() {
        throw Object.assign(new Error('no credential'), { requestSent: false })
      },
    }
    const thrown = await runWith(throwing)
    expect(thrown.events.map((event) => event.type)).toEqual([
      'run.started',
      'step.started',
      'run.error',
    ])
    expect(thrown.result.usage).toEqual({ inputTokens: 0, outputTokens: 0 })

    const charged = await runWith(sent)
    const request = sent.requests[0]
    if (request === undefined) throw new Error('the model was not called')
    const usage = { inputTokens: inputBound(request), outputTokens: 50, estimated: true }
    expect(charged.events.slice(-2)).toEqual([
      { type: 'usage', usage },
      { type: 'run.error', error: { name: 'Error', message: 'cut' } },
    ])
  })

  it('FR-B5: given 200 scripts and budgets generated from a fixed seed, some of whose replies ignore the output bound, each with its expected stop computed independently of the core, when they run, then every run stops with its expected reason, no model call starts without fitting the remaining token limits, and the totals exceed a limit only by what a reply reported beyond its bound', async () => {
    const random = seeded(20261129)
    const stops = new Set<StopReason>()
    let overruns = 0
    for (let index = 0; index < 200; index++) {
      const scenario = generate(random)
      const expected = oracle(scenario)
      const model = generatedModel(scenario.turns)
      const agent = defineAgent({
        name: 'a',
        model,
        tools: [look],
        budget: scenario.budget,
        ...settings(),
      })

      const result = await agent.run('Go').result

      const label = `case ${index}: ${JSON.stringify(scenario)}`
      expect(result.stopReason, label).toBe(expected.stop)
      expect(
        model.requests.map((request) => request.maxOutputTokens),
        label,
      ).toEqual(expected.sent)
      const { maxInputTokens, maxOutputTokens } = scenario.budget
      if (maxInputTokens !== undefined) {
        expect(result.usage.inputTokens, label).toBeLessThanOrEqual(maxInputTokens)
      }
      if (maxOutputTokens !== undefined) {
        expect(result.usage.outputTokens, label).toBeLessThanOrEqual(
          maxOutputTokens + expected.excess,
        )
        if (result.usage.outputTokens > maxOutputTokens) overruns++
      }
      stops.add(expected.stop)
    }
    expect([...stops].sort()).toEqual(['budget', 'end', 'max_steps'])
    expect(overruns).toBeGreaterThan(0)
  })

  it('FR-B6: given a model that reports no usage, or counts that are not non-negative integers, when the model call ends, then each missing or invalid count is charged at its worst case, the usage event has estimated: true, and the token limits hold', async () => {
    const unreported = scriptedModel([
      lookTurn('c1', { inputTokens: 10, outputTokens: 5 }),
      lookTurn('c2'),
      lookTurn('c3'),
    ])
    const invalid = scriptedModel([
      lookTurn('c1', { inputTokens: 10, outputTokens: 5 }),
      lookTurn('c2', { inputTokens: Number.NaN, outputTokens: 7 }),
      lookTurn('c3', { inputTokens: -4, outputTokens: 2.5 }),
    ])
    const runWith = async (model: ScriptedModel) => {
      const agent = defineAgent({
        name: 'a',
        model,
        tools: [look],
        budget: { maxSteps: 10, maxOutputTokens: 100 },
        ...settings(),
      })
      const run = agent.run('Go')
      const usages = (await collect(run)).flatMap((event) =>
        event.type === 'usage' ? [event.usage] : [],
      )
      const bound = (call: number) => {
        const request = model.requests[call]
        if (request === undefined) throw new Error(`model call ${call + 1} was not made`)
        return { inputTokens: inputBound(request), outputTokens: request.maxOutputTokens }
      }
      return { usages, result: await run.result, bound }
    }

    const missing = await runWith(unreported)
    expect(missing.usages).toEqual([
      { inputTokens: 10, outputTokens: 5 },
      { ...missing.bound(1), estimated: true },
    ])
    expect(missing.bound(1).outputTokens).toBe(95)
    expect(missing.result.stopReason).toBe('budget')
    expect(missing.result.usage).toMatchObject({ outputTokens: 100, estimated: true })

    const wrong = await runWith(invalid)
    expect(wrong.usages).toEqual([
      { inputTokens: 10, outputTokens: 5 },
      { inputTokens: wrong.bound(1).inputTokens, outputTokens: 7, estimated: true },
      { inputTokens: wrong.bound(2).inputTokens, outputTokens: 88, estimated: true },
    ])
    expect(wrong.result.stopReason).toBe('budget')
    expect(wrong.result.usage).toMatchObject({ outputTokens: 100, estimated: true })
  })
})

type GeneratedTurn = {
  readonly tool: boolean
  readonly usage?: { input: number; output: number }
  /** The reply reports its scripted output even beyond the request's bound. */
  readonly ignoresBound?: boolean
}
type Scenario = { readonly budget: Budget; readonly turns: readonly GeneratedTurn[] }

function generate(random: ReturnType<typeof seeded>): Scenario {
  const maybe = (probability: number, value: () => number) =>
    random.chance(probability) ? value() : undefined
  const maxSteps = random.int(1, 6)
  const maxInputTokens = maybe(0.4, () => random.int(100, 1500))
  const maxOutputTokens = maybe(0.6, () => random.int(0, 120))
  const turns = Array.from({ length: maxSteps }, (): GeneratedTurn => {
    const tool = random.chance(0.75)
    if (!random.chance(0.7)) return { tool }
    const usage = { input: random.int(1, 60), output: random.int(1, 60) }
    return random.chance(0.2) ? { tool, usage, ignoresBound: true } : { tool, usage }
  })
  const budget: Budget = {
    maxSteps,
    ...(maxInputTokens === undefined ? {} : { maxInputTokens }),
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
  }
  return { budget, turns }
}

/** A model that follows its script and honours the request's output bound, unless told not to. */
function generatedModel(turns: readonly GeneratedTurn[]) {
  const requests: ModelRequest[] = []
  const model: ModelPort = {
    id: 'test:generated',
    async *stream(request) {
      const turn = turns[requests.length]
      requests.push(request)
      if (turn === undefined) throw new Error(`unscripted model call ${requests.length}`)
      if (turn.tool) {
        yield { type: 'tool-call', callId: `c${requests.length}`, name: 'look', input: '{}' }
      } else yield { type: 'text-delta', delta: 'done' }
      const finishReason = { unified: turn.tool ? ('tool-calls' as const) : ('stop' as const) }
      if (!turn.usage) {
        yield { type: 'finish', finishReason }
        return
      }
      const bound = turn.ignoresBound === true ? Infinity : (request.maxOutputTokens ?? Infinity)
      const outputTokens = Math.min(turn.usage.output, bound)
      yield { type: 'finish', finishReason, usage: { inputTokens: turn.usage.input, outputTokens } }
    },
  }
  return { ...model, requests }
}

/**
 * The expected stop and output bounds of a scenario, computed from ADR 0002, section 3, without
 * the core: byte lengths with `TextEncoder`. `excess` sums the output tokens that replies
 * reported beyond their request's bound.
 */
function oracle({ budget, turns }: Scenario) {
  const messages: unknown[] = [user]
  const sent: (number | undefined)[] = []
  let input = 0
  let output = 0
  let excess = 0
  const done = (stop: StopReason) => ({ stop, sent, excess })
  for (let step = 0; ; step++) {
    if (step >= budget.maxSteps) return done('max_steps')
    const request = {
      messages,
      tools: [spec],
      toolChoice: 'auto',
      responseFormat: { type: 'text' },
    }
    const bound = new TextEncoder().encode(JSON.stringify(request)).length
    if (budget.maxInputTokens !== undefined && input + bound > budget.maxInputTokens) {
      return done('budget')
    }
    const allowed =
      budget.maxOutputTokens === undefined ? Infinity : budget.maxOutputTokens - output
    if (allowed < 1) return done('budget')
    sent.push(allowed === Infinity ? undefined : allowed)
    const turn = turns[step]
    if (turn === undefined) throw new Error('the scenario has fewer turns than steps')
    const reported =
      turn.usage && (turn.ignoresBound ? turn.usage.output : Math.min(turn.usage.output, allowed))
    const charged = turn.usage
      ? [turn.usage.input, reported ?? 0]
      : [bound, allowed === Infinity ? 0 : allowed]
    const [inputTokens = 0, outputTokens = 0] = charged
    input += inputTokens
    output += outputTokens
    excess += Math.max(0, outputTokens - allowed)
    if (!turn.tool) return done('end')
    const callId = `c${step + 1}`
    messages.push(
      { role: 'assistant', content: [{ type: 'tool-call', callId, name: 'look', input: '{}' }] },
      {
        role: 'tool',
        content: [{ type: 'tool-result', callId, name: 'look', kind: 'value', output: 'seen' }],
      },
    )
  }
}

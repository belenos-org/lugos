// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Durable runs, the core half (ADR 0008, sections 2 to 4): save points, idempotency keys and the
// run's answers to a save port that loses its lease or fails.
import { describe, expect, it } from 'vitest'
import type {
  AgentEvent,
  Budget,
  Middleware,
  ModelPort,
  ModelStreamPart,
  Save,
  SerializedRunState,
  Tool,
} from '../../src/index.ts'
import { defineAgent, LugosConfigError } from '../../src/index.ts'
import { conversationStore } from '../support/conversation-store.ts'
import type { SaveAnswer } from '../support/save-port.ts'
import { savePort } from '../support/save-port.ts'
import {
  fixedClock,
  scriptedModel,
  sequentialIds,
  textTurn,
  toolTurn,
} from '../support/scripted-model.ts'

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = []
  for await (const event of events) seen.push(event)
  return seen
}

type Turns = readonly (readonly ModelStreamPart[])[]

/** A scripted model that appends `model` to `log` at each model call. */
function loggedModel(turns: Turns, log: string[]): ModelPort & { readonly calls: () => number } {
  const inner = scriptedModel(turns)
  return {
    id: inner.id,
    calls: () => inner.requests.length,
    stream(request) {
      log.push('model')
      return inner.stream(request)
    },
  }
}

/** A `read` tool that appends `tool:<name>` to `log`; `needsApproval` makes it interrupt. */
function lookup(log: string[], needsApproval = false): Tool {
  return {
    name: 'lookup',
    description: 'Looks a title up.',
    inputSchema: { type: 'object' },
    effect: 'read',
    needsApproval,
    execute: () => {
      log.push('tool:lookup')
      return 'found'
    },
  }
}

const calling = toolTurn([['c1', 'lookup', '{}']])

/** A held-text agent over `lookup`, a conversation store and the model, with a logging port. */
function scenario(
  options: {
    readonly turns?: Turns
    readonly needsApproval?: boolean
    readonly answer?: (save: Save, index: number) => SaveAnswer
    readonly budget?: Budget
    readonly middleware?: readonly Middleware[]
  } = {},
) {
  const log: string[] = []
  const model = loggedModel(options.turns ?? [calling, textTurn(['Found it.'])], log)
  const store = conversationStore({ log })
  const port = savePort({ log, ...(options.answer && { answer: options.answer }) })
  const agent = defineAgent({
    name: 'librarian',
    model,
    tools: [lookup(log, options.needsApproval)],
    budget: options.budget ?? { maxSteps: 4 },
    streamText: 'held',
    middleware: [...(options.middleware ?? [])],
    clock: fixedClock(),
    ids: sequentialIds(),
  })
  const run = (durable = true, signal?: AbortSignal) =>
    agent.run('Find the title.', {
      conversation: { store, id: 'thread-1' },
      ...(durable && { durable: port }),
      ...(signal && { signal }),
    })
  return { log, model, store, port, agent, run }
}

const indexOf = (events: readonly AgentEvent[], type: AgentEvent['type']) =>
  events.findIndex((event) => event.type === type)
const points = (saves: readonly { readonly save: Save }[]) => saves.map(({ save }) => save.point)
const stateOf = (save: Save | undefined): SerializedRunState | undefined =>
  save && 'state' in save ? save.state : undefined

describe('durable runs: save points', () => {
  it("FR-RS3: given an agent with a conversation store double, streamText: 'held', a lookup (read) tool, a script whose step 1 calls it and whose step 2 ends with text, and durable set to the save port double; the same run without durable; a variant whose tool needs approval, when they run, then with the port the saves are, in order: created (the run's first state) before run.started is yielded; model with saved.worstCase before each model call; reply before the reply's held text.delta and before any tool runs; the conversation append; end with { stopReason: 'end', output }, output equal to the stored exchange's, before run.finished is yielded; no save carries a journal entry for lookup; without durable, the events are identical (ids normalised) and nothing is saved; the approval variant saves interrupt with the interrupt state before its interrupt event", async () => {
    const durable = scenario()
    const events = await durable.port.collect(durable.run())
    const { saves } = durable.port

    expect(durable.log).toEqual([
      'save:created',
      'load',
      'save:model',
      'model',
      'save:reply',
      'tool:lookup',
      'save:model',
      'model',
      'save:reply',
      'append',
      'save:end',
    ])
    const [created, model1, , model2, reply2, ended] = saves
    expect(created?.yielded).toBe(0)
    const first = stateOf(created?.save)
    expect(first).toMatchObject({ version: 1, runId: 'id-1', agent: 'librarian', step: 0 })
    expect(first?.saved).toEqual({ point: 'created' })
    expect(first?.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'Find the title.' }] },
    ])
    for (const model of [model1, model2]) {
      expect(stateOf(model?.save)?.saved).toEqual({
        point: 'model',
        worstCase: expect.objectContaining({ inputTokens: expect.any(Number) }),
      })
    }
    const delta = indexOf(events, 'text.delta')
    expect(delta).toBeGreaterThan(-1)
    expect(reply2?.yielded).toBeLessThanOrEqual(delta)
    expect(stateOf(reply2?.save)?.saved).toEqual({ point: 'reply' })
    const stored = durable.store.exchanges.get('thread-1')
    expect(stored?.map((exchange) => exchange.output)).toEqual(['Found it.'])
    expect(ended?.save).toMatchObject({
      point: 'end',
      end: { stopReason: 'end', output: 'Found it.' },
    })
    expect(ended?.yielded).toBeLessThanOrEqual(indexOf(events, 'run.finished'))
    expect(saves.every(({ save }) => !('entry' in save))).toBe(true)

    const plain = scenario()
    expect(await collect(plain.run(false))).toEqual(events)
    expect(plain.port.saves).toEqual([])

    const asking = scenario({ needsApproval: true })
    const interrupted = await asking.port.collect(asking.run())
    expect(points(asking.port.saves)).toEqual(['created', 'model', 'reply', 'interrupt'])
    const asked = interrupted.find((event) => event.type === 'interrupt')
    const saved = asking.port.saves.at(-1)
    expect(stateOf(saved?.save)).toEqual(asked?.type === 'interrupt' ? asked.state : 'no interrupt')
    expect(saved?.yielded).toBeLessThanOrEqual(indexOf(interrupted, 'interrupt'))
  })

  it('FR-RS4: given a resume of a checkpoint without durable; a durable run whose signal aborted before it starts, when run is called, then the resume throws LugosConfigError, with no save and no model call; the aborted run ends aborted with no save', async () => {
    const source = scenario()
    await source.port.collect(source.run())
    const checkpoint = stateOf(source.port.saves.find(({ save }) => save.point === 'reply')?.save)
    if (checkpoint?.saved?.point !== 'reply') throw new Error('no reply checkpoint')

    const resumed = scenario()
    expect(() =>
      resumed.agent.run(undefined, { resume: checkpoint, conversation: { store: resumed.store } }),
    ).toThrow(LugosConfigError)
    expect(resumed.model.calls()).toBe(0)
    expect(resumed.port.saves).toEqual([])

    const aborted = scenario()
    const controller = new AbortController()
    controller.abort()
    const events = await aborted.port.collect(aborted.run(true, controller.signal))
    expect(events).toEqual([
      { type: 'run.started', runId: 'id-1', agent: 'librarian' },
      { type: 'run.finished', stopReason: 'aborted' },
    ])
    expect(aborted.port.saves).toEqual([])
    expect(aborted.model.calls()).toBe(0)
  })

  it('FR-RS5: given durable runs that end end, max_steps, budget, denied (a beforeModel deny), aborted (an abort during a model call) and with run.error (model_incomplete); a run whose save port rejects at the reply save; one whose port throws there, when they run, then each of the first six saves end once, with its stop reason (and output for end) or its error, before its terminal event; the last two end with run.error code run_store_failed, after run.started, with no later save, no tool call, no model call and no conversation append', async () => {
    const controller = new AbortController()
    const cut: ModelStreamPart[] = [
      { type: 'text-delta', delta: 'Cut' },
      { type: 'finish', finishReason: { unified: 'length' } },
    ]
    const cases = [
      { setup: scenario(), end: { stopReason: 'end', output: 'Found it.' } },
      { setup: scenario({ budget: { maxSteps: 1 } }), end: { stopReason: 'max_steps' } },
      {
        setup: scenario({ budget: { maxSteps: 4, maxInputTokens: 1 } }),
        end: { stopReason: 'budget' },
      },
      {
        setup: scenario({
          middleware: [{ beforeModel: () => ({ kind: 'deny', reason: 'quota' }) }],
        }),
        end: { stopReason: 'denied' },
      },
      {
        setup: scenario({ turns: [cut] }),
        end: { error: expect.objectContaining({ code: 'model_incomplete' }) },
      },
    ]
    for (const { setup, end } of cases) {
      const events = await setup.port.collect(setup.run())
      const ends = setup.port.saves.filter(({ save }) => save.point === 'end')
      expect(ends).toHaveLength(1)
      expect(setup.port.saves.at(-1)?.save).toEqual({ point: 'end', state: expect.anything(), end })
      expect(ends[0]?.yielded).toBe(events.length - 1)
    }

    const stuck = scenario()
    const abortingModel: ModelPort = {
      id: 'test:scripted',
      async *stream() {
        controller.abort()
        yield* []
        await new Promise(() => {})
      },
    }
    const aborting = defineAgent({
      name: 'librarian',
      model: abortingModel,
      budget: { maxSteps: 2 },
      clock: fixedClock(),
      ids: sequentialIds(),
    })
    const abortedEvents = await stuck.port.collect(
      aborting.run('Go.', { durable: stuck.port, signal: controller.signal, model: abortingModel }),
    )
    expect(abortedEvents.at(-1)).toEqual({ type: 'run.finished', stopReason: 'aborted' })
    expect(points(stuck.port.saves)).toEqual(['created', 'model', 'end'])
    expect(stuck.port.saves.at(-1)?.save).toMatchObject({ end: { stopReason: 'aborted' } })
    expect(stuck.port.saves.at(-1)?.yielded).toBe(abortedEvents.length - 1)

    for (const answer of ['reject', 'throw'] as const) {
      const failing = scenario({ answer: (save) => (save.point === 'reply' ? answer : 'ok') })
      const events = await failing.port.collect(failing.run())
      expect(events[0]?.type).toBe('run.started')
      expect(events.at(-1)).toEqual({
        type: 'run.error',
        error: expect.objectContaining({ code: 'run_store_failed' }),
      })
      expect(failing.log.at(-1)).toBe('save:reply')
      expect(failing.log.filter((entry) => entry === 'model')).toHaveLength(1)
      expect(failing.store.calls.map((call) => call.method)).toEqual(['load'])
    }
  })
})

describe('durable runs: idempotency keys', () => {
  /** Tools `a`, `b` and `c` that record their keys; `b` needs approval when `asking`. */
  function keyed(turns: Turns, asking = false) {
    const keys: string[] = []
    const tool = (name: string, needsApproval = false): Tool => ({
      name,
      description: `The ${name} tool.`,
      inputSchema: { type: 'object' },
      effect: 'write',
      needsApproval,
      execute: (_input, ctx) => {
        keys.push(`${name}=${ctx.idempotencyKey}`)
        return 'done'
      },
    })
    const agent = defineAgent({
      name: 'keeper',
      model: scriptedModel(turns),
      tools: [tool('a'), tool('b', asking), tool('c')],
      budget: { maxSteps: 4 },
      clock: fixedClock(),
      ids: sequentialIds(),
    })
    return { keys, agent }
  }
  const twoThenOne: Turns = [
    toolTurn([
      ['c1', 'a', '{}'],
      ['c2', 'b', '{}'],
    ]),
    toolTurn([['c1', 'c', '{}']]),
    textTurn(['Done.']),
  ]

  it(`FR-IK1: given tools that record ctx.idempotencyKey; a run whose step 1 calls two tools and step 2 one tool, through a provider double that repeats the callId c1 in both steps; a second run of the same script; a run interrupted for approval of its second call, whose state goes through a JSON round trip and resumes approved; each without durable, when they run, then the keys are \`\${runId}:1:0\`, \`\${runId}:1:1\` and \`\${runId}:2:0\`; the second run's keys share none with the first's; the resumed call executes with the key of its original step and index`, async () => {
    const { keys, agent } = keyed([...twoThenOne, ...twoThenOne])
    const first = (await agent.run('Go.').result).stopReason
    expect(first).toBe('end')
    const firstKeys = [...keys]
    // The run's id is the first id; each model call takes one more for its message id.
    expect(firstKeys).toEqual(['a=id-1:1:0', 'b=id-1:1:1', 'c=id-1:2:0'])
    keys.length = 0
    await agent.run('Again.').result
    expect(keys).toHaveLength(3)
    const keyOf = (entry: string) => entry.slice(entry.indexOf('=') + 1)
    expect(keys.map(keyOf).filter((key) => firstKeys.map(keyOf).includes(key))).toEqual([])
    const [secondRun] = keys.map((entry) => keyOf(entry).split(':')[0])
    expect(keys.map(keyOf)).toEqual([`${secondRun}:1:0`, `${secondRun}:1:1`, `${secondRun}:2:0`])

    const asking = keyed(twoThenOne, true)
    const interrupted = await asking.agent.run('Go.').result
    expect(interrupted.stopReason).toBe('interrupted')
    expect(asking.keys).toEqual(['a=id-1:1:0'])
    const state: SerializedRunState = JSON.parse(JSON.stringify(interrupted.state))
    const [request] = state.approvals
    const approvals = { [request?.requestId ?? '']: { answer: 'approved' as const } }
    const resumed = await asking.agent.run(undefined, { resume: state, approvals }).result
    expect(resumed.stopReason).toBe('end')
    expect(asking.keys).toEqual(['a=id-1:1:0', 'b=id-1:1:1', 'c=id-1:2:0'])
  })
})

describe('durable runs: lost leases', () => {
  it('FR-LS2: given a durable run whose save port answers lost to, in turn, the created, model, reply, interrupt and end saves, when they run, then each ends with run.error code lease_lost, a value, emitted after run.started (also for the created save); after the lost save there is no other save, no model call, no tool call, no conversation append and no run.finished', async () => {
    for (const point of ['created', 'model', 'reply', 'interrupt', 'end'] as const) {
      const lost = scenario({
        needsApproval: point === 'interrupt',
        answer: (save) => (save.point === point ? 'lost' : 'ok'),
      })
      const events = await lost.port.collect(lost.run())
      expect(events[0]?.type).toBe('run.started')
      expect(events.at(-1)).toEqual({
        type: 'run.error',
        error: expect.objectContaining({ code: 'lease_lost' }),
      })
      expect(events.filter((event) => event.type === 'run.finished')).toEqual([])
      expect(events.filter((event) => event.type === 'interrupt')).toEqual([])
      expect(lost.log.at(-1)).toBe(`save:${point}`)
      expect(lost.log.filter((entry) => entry === `save:${point}`)).toHaveLength(1)
    }
  })
})

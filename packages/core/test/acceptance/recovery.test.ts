// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Durable runs, the core half of recovery (ADR 0008, sections 4 and 5): the journal around write
// tool calls, unknown outcomes, and recovery from each checkpoint.
import { describe, expect, it } from 'vitest'
import type {
  Agent,
  AgentEvent,
  Approvals,
  JournalEntry,
  ModelPort,
  ModelRequest,
  ModelStreamPart,
  SerializedRunState,
  Tool,
} from '../../src/index.ts'
import { defineAgent, LugosConfigError, requestByteLength } from '../../src/index.ts'
import { conversationStore } from '../support/conversation-store.ts'
import type { SaveAnswer } from '../support/save-port.ts'
import { savePort } from '../support/save-port.ts'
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

/** A tool that logs `<name>` when it starts and `<name>:done` when it ends; `hold` delays the end. */
function logged(
  name: string,
  log: string[],
  setup: Partial<Pick<Tool, 'effect' | 'idempotent' | 'needsApproval'>> & {
    readonly hold?: () => Promise<void>
    readonly keys?: string[]
  } = {},
): Tool {
  const { hold, keys, ...fields } = setup
  return {
    name,
    description: `The ${name} tool.`,
    inputSchema: { type: 'object' },
    effect: 'write',
    ...fields,
    execute: async (_input, ctx) => {
      log.push(name)
      keys?.push(ctx.idempotencyKey)
      await hold?.()
      log.push(`${name}:done`)
      return `${name} done`
    },
  }
}

const lookupAndPublish = toolTurn([
  ['c1', 'lookup', '{}'],
  ['c2', 'publish', '{}'],
])

/** An agent over `lookup` (read) and `publish` (write), whose model logs `model`. */
function publisher(
  turns: Turns,
  options: {
    readonly publishIdempotent?: boolean
    readonly asked?: string[]
    readonly keys?: string[]
    readonly hold?: () => Promise<void>
  } = {},
) {
  const log: string[] = []
  const inner = scriptedModel(turns)
  const model: ModelPort & { readonly requests: readonly ModelRequest[] } = {
    id: inner.id,
    requests: inner.requests,
    stream(request) {
      log.push('model')
      return inner.stream(request)
    },
  }
  const agent = defineAgent({
    name: 'publisher',
    model,
    tools: [
      logged('lookup', log, { effect: 'read' }),
      logged('publish', log, {
        ...(options.publishIdempotent && { idempotent: true }),
        needsApproval: () => {
          options.asked?.push('publish')
          return false
        },
        ...(options.keys && { keys: options.keys }),
        ...(options.hold && { hold: options.hold }),
      }),
    ],
    budget: { maxSteps: 4 },
    clock: fixedClock(),
    ids: sequentialIds(),
  })
  return { log, model, agent }
}

/** The reply checkpoint of an uncrashed durable run whose reply calls lookup and publish. */
async function replyCheckpoint() {
  const original = publisher([lookupAndPublish, textTurn(['Published.'])])
  const port = savePort()
  await port.collect(original.agent.run('Publish it.', { durable: port }))
  const reply = port.saves.find(({ save }) => save.point === 'reply')?.save
  if (reply === undefined || !('state' in reply)) throw new Error('no reply checkpoint')
  return { state: reply.state, key: `${reply.state.runId}:1:1` }
}

const toolMessageOf = (request: ModelRequest | undefined) =>
  JSON.stringify(request?.messages.filter((message) => message.role === 'tool'))
const interruptsOf = (events: readonly AgentEvent[]) =>
  events.flatMap((event) => (event.type === 'interrupt' ? [event] : []))

describe('durable runs: the journal', () => {
  it('FR-IK3: given a durable run, maxParallelTools: 2, whose reply calls publish and archive (both write) and lookup (read), with the save port double, when it runs, then for each write call: a begin save { key } precedes its execute, and a settle save with its outcome precedes its tool.result event; lookup gets neither; at most two executes overlap', async () => {
    const log: string[] = []
    let running = 0
    let most = 0
    const hold = async () => {
      most = Math.max(most, ++running)
      for (let tick = 0; tick < 50; tick++) await Promise.resolve()
      running--
    }
    const agent = defineAgent({
      name: 'publisher',
      model: scriptedModel([
        toolTurn([
          ['c1', 'publish', '{}'],
          ['c2', 'archive', '{}'],
          ['c3', 'lookup', '{}'],
        ]),
        textTurn(['Done.']),
      ]),
      tools: [
        logged('publish', log, { hold }),
        logged('archive', log, { hold }),
        logged('lookup', log, { effect: 'read', hold }),
      ],
      maxParallelTools: 2,
      budget: { maxSteps: 3 },
      clock: fixedClock(),
      ids: sequentialIds(),
    })
    const port = savePort({ log })
    const events = await port.collect(agent.run('Publish and archive.', { durable: port }))
    expect(events.at(-1)).toMatchObject({ type: 'run.finished', stopReason: 'end' })

    for (const [name, key] of [
      ['publish', 'id-1:1:0'],
      ['archive', 'id-1:1:1'],
    ] as const) {
      expect(log.indexOf(`save:begin:${key}`)).toBeGreaterThan(-1)
      expect(log.indexOf(`save:begin:${key}`)).toBeLessThan(log.indexOf(name))
      expect(log.indexOf(`save:settle:${key}`)).toBeGreaterThan(log.indexOf(`${name}:done`))
      const begin = port.saves.find(
        ({ save }) => save.point === 'begin' && save.entry.key === key,
      )?.save
      expect(begin).toEqual({ point: 'begin', entry: { key } })
      const settle = port.saves.find(
        ({ save }) => save.point === 'settle' && save.entry.key === key,
      )
      expect(settle?.save).toEqual({
        point: 'settle',
        entry: { key, outcome: { type: 'returned', value: `${name} done` } },
      })
      const result = events.findIndex(
        (event) => event.type === 'tool.result' && event.result.name === name,
      )
      expect(settle?.yielded).toBeLessThanOrEqual(result)
    }
    expect(log.filter((entry) => entry.includes('id-1:1:2'))).toEqual([])
    expect(log.filter((entry) => entry.startsWith('save:begin'))).toHaveLength(2)
    expect(most).toBeLessThanOrEqual(2)
    expect(most).toBeGreaterThan(1)
  })

  it('journals an external tool call that is not idempotent like a write call: a begin save precedes its execute, a settle save follows it, and a begun entry recovers as an unknown outcome (Regression: M5 judge finding C19, 52eb82d)', async () => {
    const notifier = (turns: Turns, log: string[]) =>
      defineAgent({
        name: 'notifier',
        model: scriptedModel(turns),
        tools: [logged('notify', log, { effect: 'external' })],
        budget: { maxSteps: 2 },
        clock: fixedClock(),
        ids: sequentialIds(),
      })
    const log: string[] = []
    const port = savePort({ log })
    const turns = [toolTurn([['c1', 'notify', '{}']]), textTurn(['Sent.'])]
    const events = await port.collect(notifier(turns, log).run('Notify.', { durable: port }))
    expect(events.at(-1)).toMatchObject({ type: 'run.finished', stopReason: 'end' })
    const key = 'id-1:1:0'
    expect(log.filter((entry) => entry.startsWith('notify') || entry.endsWith(key))).toEqual([
      `save:begin:${key}`,
      'notify',
      'notify:done',
      `save:settle:${key}`,
    ])

    const reply = port.saves.find(({ save }) => save.point === 'reply')?.save
    if (reply === undefined || !('state' in reply)) throw new Error('no reply checkpoint')
    const recoveredLog: string[] = []
    const recoveredPort = savePort({ journal: [{ key }] })
    const recovered = await recoveredPort.collect(
      notifier([], recoveredLog).run(undefined, { resume: reply.state, durable: recoveredPort }),
    )
    expect(interruptsOf(recovered).map((event) => event.request)).toMatchObject([
      { outcomeUnknown: { key }, effect: 'external', call: { callId: 'c1', name: 'notify' } },
    ])
    expect(recoveredLog).toEqual([])
  })

  it("FR-IK4: given a checkpoint at saved.point: 'reply' whose reply calls lookup and publish, with durable.journal holding publish's entry with a returned outcome V; the same with a coded outcome, when each is resumed, then publish's needsApproval and execute are not called and no begin is saved for it; the model's next request holds V (then the coded error) as publish's result; lookup executes once; the run ends end", async () => {
    const { state, key } = await replyCheckpoint()
    const outcomes = [
      { type: 'returned', value: { published: 'V' } },
      { type: 'coded', code: 'tool_failed', message: 'The site refused it.' },
    ] as const
    for (const outcome of outcomes) {
      const asked: string[] = []
      const resumed = publisher([textTurn(['Published.'])], { asked })
      const port = savePort({ log: resumed.log, journal: [{ key, outcome }] })
      const events = await port.collect(
        resumed.agent.run(undefined, { resume: state, durable: port }),
      )
      expect(asked).toEqual([])
      expect(resumed.log.filter((entry) => entry === 'publish')).toEqual([])
      expect(resumed.log.filter((entry) => entry.startsWith('save:begin'))).toEqual([])
      expect(resumed.log.filter((entry) => entry === 'lookup')).toHaveLength(1)
      const sent = toolMessageOf(resumed.model.requests[0])
      expect(sent).toContain(
        JSON.stringify(
          outcome.type === 'returned'
            ? outcome.value
            : { code: outcome.code, message: outcome.message },
        ),
      )
      expect(events.at(-1)).toMatchObject({ type: 'run.finished', stopReason: 'end' })
    }
  })

  it("FR-IK5: given the checkpoint of FR-IK4 with publish's entry without outcome; the same where publish declares idempotent: true, when they are resumed, then the first ends interrupted with one request whose outcomeUnknown.key is the entry's key, whose effect is write and whose call is publish's; execute did not run. Resumed approved (after a JSON round trip), publish executes once with the same key, its begin carrying attempt equal to the request's requestId; resumed denied with a reason, the model receives the tool error tool_outcome_unknown with that reason and execute never runs; resumed approved with an input, run throws LugosConfigError. The idempotent variant never interrupts and executes once with the same key", async () => {
    const { state, key } = await replyCheckpoint()
    const journal: JournalEntry[] = [{ key }]
    const first = publisher([], {})
    const port = savePort({ journal })
    const events = await port.collect(first.agent.run(undefined, { resume: state, durable: port }))
    const asked = interruptsOf(events)
    expect(asked).toHaveLength(1)
    const [unknown] = asked
    expect(unknown?.request).toMatchObject({
      outcomeUnknown: { key },
      effect: 'write',
      call: { callId: 'c2', name: 'publish', input: '{}' },
    })
    expect(first.log.filter((entry) => entry === 'publish')).toEqual([])
    expect(events.at(-1)).toEqual({ type: 'run.finished', stopReason: 'interrupted' })
    const interrupted: SerializedRunState = JSON.parse(JSON.stringify(unknown?.state))
    const requestId = unknown?.request.requestId ?? ''

    const keys: string[] = []
    const approved = publisher([textTurn(['Published.'])], { keys })
    const approvedPort = savePort({ journal })
    const approvals: Approvals = { [requestId]: { answer: 'approved' } }
    const done = await approvedPort.collect(
      approved.agent.run(undefined, { resume: interrupted, approvals, durable: approvedPort }),
    )
    expect(done.at(-1)).toMatchObject({ type: 'run.finished', stopReason: 'end' })
    expect(keys).toEqual([key])
    expect(approvedPort.saves.find(({ save }) => save.point === 'begin')?.save).toEqual({
      point: 'begin',
      entry: { key, attempt: requestId },
    })

    const denied = publisher([textTurn(['Not published.'])])
    const deniedPort = savePort({ journal })
    const reason = 'Check the site first.'
    await deniedPort.collect(
      denied.agent.run(undefined, {
        resume: interrupted,
        approvals: { [requestId]: { answer: 'denied', reason } },
        durable: deniedPort,
      }),
    )
    expect(denied.log.filter((entry) => entry === 'publish')).toEqual([])
    expect(toolMessageOf(denied.model.requests[0])).toContain(
      JSON.stringify({ code: 'tool_outcome_unknown', message: reason }),
    )

    const edited = publisher([])
    expect(() =>
      edited.agent.run(undefined, {
        resume: interrupted,
        approvals: { [requestId]: { answer: 'approved', input: { id: 'other' } } },
        durable: savePort({ journal }),
      }),
    ).toThrow(LugosConfigError)

    const idempotentKeys: string[] = []
    const idempotent = publisher([textTurn(['Published.'])], {
      publishIdempotent: true,
      keys: idempotentKeys,
    })
    const idempotentPort = savePort({ journal })
    const again = await idempotentPort.collect(
      idempotent.agent.run(undefined, { resume: state, durable: idempotentPort }),
    )
    expect(interruptsOf(again)).toEqual([])
    expect(again.at(-1)).toMatchObject({ type: 'run.finished', stopReason: 'end' })
    expect(idempotentKeys).toEqual([key])
  })

  it("FR-IK6: given the approved resume of FR-IK5, whose save port stops answering after publish's begin (the process dies during the approved retry); a recovery from the same state and answers, with durable.journal holding that begin entry stamped with the approval's requestId, when the recovery runs, then it ends interrupted with a new unknown-outcome request (another requestId) for the same key; publish.execute has run twice in total (the original and the approved retry) and not a third time", async () => {
    const keys: string[] = []
    const original = publisher([lookupAndPublish, textTurn(['Published.'])], { keys })
    const originalPort = savePort()
    await originalPort.collect(original.agent.run('Publish it.', { durable: originalPort }))
    const reply = originalPort.saves.find(({ save }) => save.point === 'reply')?.save
    if (reply === undefined || !('state' in reply)) throw new Error('no reply checkpoint')
    const key = `${reply.state.runId}:1:1`
    expect(keys).toEqual([key])

    const recovered = publisher([], { keys })
    const port = savePort({ journal: [{ key }] })
    const [asked] = interruptsOf(
      await port.collect(recovered.agent.run(undefined, { resume: reply.state, durable: port })),
    )
    if (asked === undefined) throw new Error('no unknown-outcome request')
    const { requestId } = asked.request
    const approvals: Approvals = { [requestId]: { answer: 'approved' } }

    const dying = publisher([textTurn(['Published.'])], { keys })
    let begun = false
    const died = deferred()
    const dyingPort = savePort({
      journal: [{ key }],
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
      dying.agent.run(undefined, { resume: asked.state, approvals, durable: dyingPort }),
    )
    await died.promise
    expect(keys).toEqual([key, key])
    expect(dyingPort.saves.at(-1)?.save.point).toBe('settle')

    const recovery = publisher([], { keys })
    const recoveryPort = savePort({ journal: [{ key, attempt: requestId }] })
    const events = await recoveryPort.collect(
      recovery.agent.run(undefined, { resume: asked.state, approvals, durable: recoveryPort }),
    )
    const [again] = interruptsOf(events)
    expect(events.at(-1)).toEqual({ type: 'run.finished', stopReason: 'interrupted' })
    expect(again?.request.outcomeUnknown).toEqual({ key })
    expect(again?.request.requestId).not.toBe(requestId)
    expect(keys).toEqual([key, key])
  })
})

describe('durable runs: recovery from a checkpoint', () => {
  it("FR-KP2: given a checkpoint at saved.point: 'model' with step 1 and worst case W; the same with maxOutputTokens equal to W's output tokens, when each is resumed, then the first emits, after run.started and before any model call, a usage event equal to W marked estimated; its next step.started is step 1 again; RunResult.usage is W plus the later replies' usage, marked estimated. The second ends with budget and makes no model call", async () => {
    for (const maxOutputTokens of [undefined, 100]) {
      const budget = { maxSteps: 2, ...(maxOutputTokens && { maxOutputTokens }) }
      const build = (turns: Turns) => {
        const model = scriptedModel(turns)
        const agent = defineAgent({
          name: 'writer',
          model,
          budget,
          clock: fixedClock(),
          ids: sequentialIds(),
        })
        return { model, agent }
      }
      const original = build([textTurn(['Draft.'])])
      const port = savePort()
      await port.collect(original.agent.run('Write it.', { durable: port }))
      const saved = port.saves.find(({ save }) => save.point === 'model')?.save
      if (saved === undefined || !('state' in saved)) throw new Error('no model checkpoint')
      expect(saved.state).toMatchObject({ step: 1, saved: { point: 'model' } })
      const [request] = original.model.requests
      if (request === undefined) throw new Error('no model call')
      const W = {
        inputTokens: requestByteLength(request),
        outputTokens: request.maxOutputTokens ?? 0,
      }

      const resumed = build([textTurn(['Draft.'], 12, 4)])
      const resumedPort = savePort()
      const handle = resumed.agent.run(undefined, { resume: saved.state, durable: resumedPort })
      const events = await resumedPort.collect(handle)
      if (maxOutputTokens === undefined) {
        expect(events.slice(0, 3)).toEqual([
          {
            type: 'run.started',
            runId: saved.state.runId,
            agent: 'writer',
            model: 'test:scripted',
          },
          { type: 'usage', usage: { ...W, estimated: true } },
          { type: 'step.started', step: 1 },
        ])
        expect(resumed.model.requests).toHaveLength(1)
        expect(await handle.result).toMatchObject({
          stopReason: 'end',
          usage: {
            inputTokens: W.inputTokens + 12,
            outputTokens: W.outputTokens + 4,
            estimated: true,
          },
        })
      } else {
        expect(W.outputTokens).toBe(maxOutputTokens)
        expect(events.at(-1)).toEqual({ type: 'run.finished', stopReason: 'budget' })
        expect(resumed.model.requests).toHaveLength(0)
      }
    }
  })

  it('recovers a conversation run from its created checkpoint by loading its history before the first model call (Regression: M5 judge finding C46, 52eb82d)', async () => {
    const prior = { runId: 'r0', input: 'Earlier?', output: 'Earlier.' }
    const build = () => {
      const model = scriptedModel([textTurn(['Now.'])])
      const store = conversationStore()
      store.exchanges.set('t', [prior])
      const agent = defineAgent({
        name: 'chatter',
        model,
        budget: { maxSteps: 1 },
        clock: fixedClock(),
        ids: sequentialIds(),
      })
      return { model, store, agent }
    }
    const original = build()
    const port = savePort()
    await port.collect(
      original.agent.run('Now?', {
        durable: port,
        conversation: { store: original.store, id: 't' },
      }),
    )
    const created = port.saves.find(({ save }) => save.point === 'created')?.save
    if (created === undefined || !('state' in created)) throw new Error('no created checkpoint')

    const recovered = build()
    const recoveredPort = savePort()
    const events = await recoveredPort.collect(
      recovered.agent.run(undefined, {
        resume: created.state,
        durable: recoveredPort,
        conversation: { store: recovered.store },
      }),
    )
    expect(events.at(-1)).toMatchObject({ type: 'run.finished', stopReason: 'end' })
    expect(recovered.store.calls[0]).toEqual({ method: 'load', id: 't', query: { last: 10 } })
    const sent = JSON.stringify(recovered.model.requests[0]?.messages)
    expect(sent).toContain('Earlier?')
    expect(recovered.model.requests[0]?.messages).toEqual(original.model.requests[0]?.messages)
  })

  it("FR-KP3: given reply checkpoints of: a text reply with streamText: 'held'; the same with live text; a JSON reply of an agent with an output schema; an endOn reply calling the end tool; each run uncrashed for comparison, when each is resumed, then no model call is made. The held run emits the held text.delta once and the live run emits none, both ending end with the text; the JSON run checks the output again and ends with the uncrashed output; the endOn run runs the end tool and ends with its value; each appends one exchange", async () => {
    const answerTool: Tool = {
      name: 'answer',
      description: 'Gives the answer.',
      inputSchema: { type: 'object' },
      effect: 'read',
      execute: (input) => ({ answered: input }),
    }
    const checks: unknown[] = []
    const validate = schema((value) => {
      checks.push(value)
      return value
    }, 'never')
    const common = { name: 'replier', budget: { maxSteps: 2 } }
    const text = textTurn(['Kept ', 'text.'])
    const kinds: readonly {
      readonly name: string
      readonly turn: readonly ModelStreamPart[]
      readonly agent: (model: ModelPort) => Agent
    }[] = [
      {
        name: 'held',
        turn: text,
        agent: (model) => defineAgent({ ...common, model, streamText: 'held' }),
      },
      { name: 'live', turn: text, agent: (model) => defineAgent({ ...common, model }) },
      {
        name: 'json',
        turn: textTurn(['{"answer":', '42}']),
        agent: (model) =>
          defineAgent({ ...common, model, output: { schema: { type: 'object' }, validate } }),
      },
      {
        name: 'endOn',
        turn: toolTurn([['c1', 'answer', '{"n":1}']]),
        agent: (model) => defineAgent({ ...common, model, tools: [answerTool], endOn: 'answer' }),
      },
    ]
    for (const { name, turn, agent: make } of kinds) {
      const build = (turns: Turns) => {
        const model = scriptedModel(turns)
        return { model, store: conversationStore(), agent: make(model) }
      }
      const original = build([turn])
      const port = savePort()
      const uncrashed = await port.collect(
        original.agent.run('Answer.', {
          durable: port,
          conversation: { store: original.store, id: 't' },
        }),
      )
      const saved = port.saves.find(({ save }) => save.point === 'reply')?.save
      if (saved === undefined || !('state' in saved))
        throw new Error(`${name}: no reply checkpoint`)

      const resumed = build([])
      const resumedPort = savePort()
      checks.length = 0
      const events = await resumedPort.collect(
        resumed.agent.run(undefined, {
          resume: saved.state,
          durable: resumedPort,
          conversation: { store: resumed.store },
        }),
      )
      expect(resumed.model.requests, name).toHaveLength(0)
      expect(events.at(-1), name).toEqual(uncrashed.at(-1))
      const deltas = events.filter((event) => event.type === 'text.delta')
      if (name === 'held') expect(deltas, name).toMatchObject([{ delta: 'Kept text.' }])
      if (name === 'live' || name === 'endOn') expect(deltas, name).toEqual([])
      if (name === 'json') expect(checks, name).toEqual([{ answer: 42 }])
      if (name === 'endOn')
        expect(events.at(-1), name).toMatchObject({ output: { answered: { n: 1 } } })
      expect(
        resumed.store.calls.map((call) => call.method),
        name,
      ).toEqual(['append'])
    }
  })
})

describe('durable runs: lost leases during tool calls', () => {
  it("FR-LS3: given a durable run with maxParallelTools: 2 whose reply calls publish, archive and send (all write); the save port answers lost to archive's begin while publish executes, when it runs, then send never executes; publish's execution settles but no settle save is made for it; there is no save after the lost one; the run ends with run.error lease_lost", async () => {
    const log: string[] = []
    const release = deferred()
    const started = deferred()
    const agent = defineAgent({
      name: 'publisher',
      model: scriptedModel([
        toolTurn([
          ['c1', 'publish', '{}'],
          ['c2', 'archive', '{}'],
          ['c3', 'send', '{}'],
        ]),
      ]),
      tools: [
        logged('publish', log, {
          hold: () => {
            started.resolve()
            return release.promise
          },
        }),
        logged('archive', log),
        logged('send', log),
      ],
      maxParallelTools: 2,
      budget: { maxSteps: 2 },
      clock: fixedClock(),
      ids: sequentialIds(),
    })
    const port = savePort({
      log,
      answer: (save) => (save.point === 'begin' && save.entry.key === 'id-1:1:1' ? 'lost' : 'ok'),
    })
    const running = port.collect(agent.run('Publish everything.', { durable: port }))
    let ended = false
    void running.then(() => {
      ended = true
    })
    // The run ends while publish still executes; publish settles only afterwards.
    await started.promise
    for (let tick = 0; tick < 500 && !ended; tick++) await Promise.resolve()
    try {
      expect(ended).toBe(true)
    } finally {
      release.resolve()
    }
    const events = await running
    expect(events.at(-1)).toEqual({
      type: 'run.error',
      error: expect.objectContaining({ code: 'lease_lost' }),
    })
    for (let tick = 0; tick < 10; tick++) await Promise.resolve()
    expect(log).toContain('publish:done')
    expect(log.filter((entry) => entry === 'send' || entry === 'archive')).toEqual([])
    expect(log.filter((entry) => entry.startsWith('save:settle'))).toEqual([])
    expect(log.filter((entry) => entry.startsWith('save:')).at(-1)).toBe('save:begin:id-1:1:1')
  })
})

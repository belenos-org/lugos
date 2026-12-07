// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-CTX20 to FR-CTX24 (plan.md, M13; ADR 0016, section 11): agentTool runs a child agent inside a
// tool call. Its outcome becomes the tool's, its usage is charged to the parent, its interrupts
// surface as the parent's returned ask, and its ids derive from the parent call's idempotency key.
import {
  type AgentEvent,
  type ApprovalRequest,
  type Approvals,
  type Budget,
  defineAgent,
  type Effect,
  type IdGen,
  type JournalEntry,
  LugosError,
  type Middleware,
  type ModelStreamPart,
  type ReportedUsage,
  type Save,
  type SavePort,
  type SerializedRunState,
  type Tool,
  type ToolResult,
  toolElicitation,
} from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { agentTool } from '../../src/index.ts'

type Turn = readonly ModelStreamPart[]
type InterruptEvent = Extract<AgentEvent, { readonly type: 'interrupt' }>

const callTurn = (calls: readonly [string, string, unknown][], usage?: ReportedUsage): Turn => [
  ...calls.map(([callId, name, input]): ModelStreamPart => {
    return { type: 'tool-call', callId, name, input: JSON.stringify(input) }
  }),
  { type: 'finish', finishReason: { unified: 'tool-calls' }, ...(usage && { usage }) },
]
const textTurn = (text: string, usage?: ReportedUsage): Turn => [
  { type: 'text-delta', delta: text },
  { type: 'finish', finishReason: { unified: 'stop' }, ...(usage && { usage }) },
]
const delegate = (callId = 'p1'): Turn => callTurn([[callId, 'delegate', { task: 'Do it.' }]])

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = []
  for await (const event of events) seen.push(event)
  return seen
}
const failure = (message: string): never => {
  throw new Error(message)
}
const resultsIn = (events: readonly AgentEvent[]): ToolResult[] =>
  events.flatMap((event) => (event.type === 'tool.result' ? [event.result] : []))
const interruptsIn = (events: readonly AgentEvent[]): InterruptEvent[] =>
  events.flatMap((event) => (event.type === 'interrupt' ? [event] : []))
const usageIn = (events: readonly AgentEvent[]) =>
  events.flatMap((event) => (event.type === 'usage' ? [event.usage] : []))
function isRecord(value: unknown): value is { readonly [key: string]: unknown } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
const recordOf = (value: unknown) => (isRecord(value) ? value : {})
const finishedIn = (events: readonly AgentEvent[]) =>
  events.findLast((e) => e.type === 'run.finished')

/** A tool the child's model may call; `seen` records each execution. */
function childTool(name: string, effect: Effect, seen: string[], fields: Partial<Tool> = {}): Tool {
  return {
    name,
    description: `The ${name} tool.`,
    inputSchema: { type: 'object' },
    effect,
    execute: (_input, ctx) => {
      seen.push(`${name}:${ctx.idempotencyKey}`)
      return `${name} done`
    },
    ...fields,
  }
}

/** A child factory over one scripted model, which keeps its place across the child's segments. */
function childOf(
  script: readonly Turn[],
  tools: readonly Tool[] = [],
  middleware: readonly Middleware[] = [],
  budget: Budget = { maxSteps: 4 },
) {
  const model = fakeModel(script)
  const factory = (ids: IdGen) =>
    defineAgent({ name: 'child', model, tools, middleware, budget, ids })
  return { model, factory }
}

/** A parent over `tool`, with its model's script; `endOn` makes the tool's value its output. */
function parentOf(tool: Tool, script: readonly Turn[], endOn = false) {
  const model = fakeModel(script)
  const agent = defineAgent({
    name: 'parent',
    model,
    tools: [tool],
    budget: { maxSteps: 4 },
    ...(endOn && { endOn: tool.name }),
  })
  return { model, agent }
}

describe('agentTool: outcomes', () => {
  it('FR-CTX20: given agentTool with onEvent, over a child that ends with output "done", children that stop with max_steps, budget and a run.error coded x, and a parent aborted while its child waits, when each parent runs, then the tool result is "done", each stop gives a tool_failed result naming the reason or the code, and on the abort onEvent receives the child run.finished with aborted and the parent ends aborted', async () => {
    const outcome = async (child: (ids: IdGen) => ReturnType<typeof defineAgent>) => {
      const tool = agentTool({ name: 'delegate', description: 'Delegates.', effect: 'read', child })
      const { agent } = parentOf(tool, [delegate(), textTurn('Parent done.')])
      const events = await collect(agent.run('Go.'))
      return resultsIn(events)[0]
    }
    const seen: string[] = []
    const done = childOf([textTurn('done')])
    expect(await outcome(done.factory)).toEqual({
      callId: 'p1',
      name: 'delegate',
      kind: 'value',
      output: 'done',
    })

    const looping = childOf(
      [callTurn([['c1', 'look', {}]])],
      [childTool('look', 'read', seen)],
      [],
      {
        maxSteps: 1,
      },
    )
    const maxSteps = await outcome(looping.factory)
    expect(maxSteps).toMatchObject({ kind: 'error', output: { code: 'tool_failed' } })
    expect(JSON.stringify(maxSteps?.output)).toContain('max_steps')

    const spending = childOf(
      [callTurn([['c1', 'look', {}]], { inputTokens: 5, outputTokens: 10 })],
      [childTool('look', 'read', seen)],
      [],
      { maxSteps: 4, maxOutputTokens: 10 },
    )
    const budget = await outcome(spending.factory)
    expect(budget).toMatchObject({ kind: 'error', output: { code: 'tool_failed' } })
    expect(JSON.stringify(budget?.output)).toContain('budget')

    const broken: Middleware = {
      prepareModel: () => {
        throw new LugosError('x', 'the child broke')
      },
    }
    const failing = childOf([textTurn('never')], [], [broken])
    const failed = await outcome(failing.factory)
    expect(failed).toMatchObject({ kind: 'error', output: { code: 'tool_failed' } })
    expect(JSON.stringify(failed?.output)).toContain('x')
    expect(JSON.stringify(failed?.output)).toContain('the child broke')

    // The abort: the child's tool waits until its signal fires.
    let started = () => {}
    const waiting = new Promise<void>((resolve) => {
      started = resolve
    })
    const hanging = childTool('wait', 'read', seen, {
      execute: (_input, ctx) =>
        new Promise((_resolve, reject) => {
          started()
          ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason))
        }),
    })
    const childEvents: AgentEvent[] = []
    let childFinished = () => {}
    const finished = new Promise<void>((resolve) => {
      childFinished = resolve
    })
    const slow = childOf([callTurn([['c1', 'wait', {}]])], [hanging])
    const tool = agentTool({
      name: 'delegate',
      description: 'Delegates.',
      effect: 'read',
      child: slow.factory,
      onEvent: (event) => {
        childEvents.push(event)
        if (event.type === 'run.finished') childFinished()
      },
    })
    const { agent } = parentOf(tool, [delegate()])
    const controller = new AbortController()
    const run = agent.run('Go.', { signal: controller.signal })
    const parentEvents = collect(run)
    await waiting
    controller.abort()
    await parentEvents
    await finished
    expect(childEvents.at(-1)).toEqual({ type: 'run.finished', stopReason: 'aborted' })
    expect((await run.result).stopReason).toBe('aborted')
    // An onEvent that throws stops the child, and its usage is still charged, once.
    const sinking = childOf(
      [
        callTurn([['c1', 'look', {}]], { inputTokens: 100, outputTokens: 70 }),
        textTurn('done', { inputTokens: 10, outputTokens: 10 }),
      ],
      [childTool('look', 'read', seen)],
    )
    const throwing = agentTool({
      name: 'delegate',
      description: 'Delegates.',
      effect: 'read',
      child: sinking.factory,
      onEvent: (event) => {
        if (event.type === 'tool.call') throw new Error('sink down')
      },
    })
    const sunk = parentOf(throwing, [
      callTurn([['p1', 'delegate', { task: 'Do it.' }]], { inputTokens: 1, outputTokens: 1 }),
      textTurn('Parent done.', { inputTokens: 1, outputTokens: 1 }),
    ])
    const handle = sunk.agent.run('Go.')
    const sunkEvents = await collect(handle)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(resultsIn(sunkEvents)[0]).toMatchObject({
      kind: 'error',
      output: { code: 'tool_failed' },
    })
    expect(JSON.stringify(resultsIn(sunkEvents)[0]?.output)).toContain('sink down')
    expect(sinking.model.requests).toHaveLength(1)
    expect((await handle.result).usage).toEqual({ inputTokens: 102, outputTokens: 72 })
  })

  it("FR-CTX21: given a parent with budget { maxOutputTokens: 100 } and an agentTool whose child's model reports outputTokens: 70, when the parent runs, then a usage event emitted when the tool call settles and before its tool.result carries the child's usage, RunResult.usage includes it, and the parent's next request has maxOutputTokens reduced by it, or the run stops with budget when nothing is left", async () => {
    const run = async (childOutput: number) => {
      const child = childOf([textTurn('done', { inputTokens: 30, outputTokens: childOutput })])
      const tool = agentTool({
        name: 'delegate',
        description: 'Delegates.',
        effect: 'read',
        child: child.factory,
      })
      const model = fakeModel([
        callTurn([['p1', 'delegate', { task: 'Do it.' }]], { inputTokens: 10, outputTokens: 5 }),
        textTurn('Parent done.', { inputTokens: 40, outputTokens: 2 }),
      ])
      const agent = defineAgent({
        name: 'parent',
        model,
        tools: [tool],
        budget: { maxSteps: 4, maxOutputTokens: 100 },
      })
      const handle = agent.run('Go.')
      const events = await collect(handle)
      return { events, model, result: await handle.result }
    }

    const fits = await run(70)
    const kinds = fits.events.map((event) =>
      event.type === 'usage' ? `usage:${event.usage.outputTokens}` : event.type,
    )
    const charged = kinds.indexOf('usage:70')
    expect(charged).toBeGreaterThan(kinds.indexOf('tool.call'))
    expect(charged).toBeLessThan(kinds.indexOf('tool.result'))
    expect(usageIn(fits.events)).toContainEqual({ inputTokens: 30, outputTokens: 70 })
    expect(fits.result.usage).toEqual({ inputTokens: 80, outputTokens: 77 })
    expect(fits.model.requests[1]?.maxOutputTokens).toBe(100 - 5 - 70)

    const spent = await run(95)
    expect(spent.result.stopReason).toBe('budget')
    expect(spent.model.requests).toHaveLength(1)

    // A child whose usage is estimated is charged to the parent as estimated.
    const unsure = childOf([textTurn('done', { outputTokens: 10 })])
    const estimating = agentTool({
      name: 'delegate',
      description: 'Delegates.',
      effect: 'read',
      child: unsure.factory,
    })
    const parent = parentOf(estimating, [delegate(), textTurn('Parent done.')])
    const estimated = await collect(parent.agent.run('Go.'))
    expect(usageIn(estimated).filter((usage) => usage.outputTokens === 10)).toMatchObject([
      { estimated: true },
    ])
  })
})

describe('agentTool: interrupts', () => {
  /** The parent's one interrupt, and its state as a store would give it back. */
  function interrupted(events: readonly AgentEvent[], state: SerializedRunState | undefined) {
    expect(interruptsIn(events).map((event) => event.type)).toEqual(['interrupt'])
    const [asked] = interruptsIn(events)
    if (asked === undefined || state === undefined) return failure('the parent did not interrupt')
    const saved: SerializedRunState = JSON.parse(JSON.stringify(state))
    return { request: asked.request, saved }
  }
  const approve = (request: ApprovalRequest, content: unknown): Approvals => ({
    [request.requestId]: { answer: 'approved', content: JSON.parse(JSON.stringify(content)) },
  })
  const decline = (request: ApprovalRequest): Approvals => ({
    [request.requestId]: { answer: 'denied', action: 'decline' },
  })

  it("FR-CTX22: given children whose interrupts are two approvals, a returned elicitation, a beforeModel hook's interrupt, and an elicitation with an approval, when each parent runs, ends interrupted, is serialized and resumed approved or declined, then the ask's form and carry describe the child's requests, an approved child resumes with the answers and the parent ends with the child's output, a declined one never resumes, the mixed child gives tool_failed, and each segment's usage is charged once", async () => {
    const segment1 = { inputTokens: 11, outputTokens: 3 }
    const segment2 = { inputTokens: 23, outputTokens: 7 }

    // Two approvals in one reply: approved with one field true and one false.
    const seen: string[] = []
    const pay = childTool('pay', 'write', seen, { needsApproval: true })
    const mail = childTool('mail', 'external', seen, { needsApproval: true })
    const approvalsChild = () =>
      childOf(
        [
          callTurn(
            [
              ['c1', 'pay', {}],
              ['c2', 'mail', {}],
            ],
            segment1,
          ),
          textTurn('Paid, not mailed.', segment2),
        ],
        [pay, mail],
      )
    const childRuns: string[] = []
    const recordRuns = (event: AgentEvent) => {
      if (event.type === 'run.started') childRuns.push(event.runId)
    }
    const first = approvalsChild()
    const tool = agentTool({
      name: 'delegate',
      description: 'Delegates.',
      effect: 'write',
      child: first.factory,
      onEvent: recordRuns,
    })
    const parent = parentOf(tool, [delegate()], true)
    const handle = parent.agent.run('Go.')
    const events = await collect(handle)
    const { request, saved } = interrupted(events, (await handle.result).state)
    // The carry holds the child's state: server state, which no client receives.
    const state = recordOf(recordOf(request.carry).state)
    expect(state.runId).toBe(childRuns[0])
    const ids = (Array.isArray(state.approvals) ? state.approvals : []).map(
      (each) => recordOf(each).requestId,
    )
    expect(ids).toHaveLength(2)
    const schema = request.elicitation?.requestedSchema ?? {}
    expect(Object.keys(schema.properties ?? {})).toEqual(ids)
    const described = JSON.stringify(schema.properties)
    for (const text of ['pay needs approval', 'pay', 'write', 'mail', 'external'])
      expect(described).toContain(text)
    expect(usageIn(events)).toContainEqual(segment1)

    const [payId, mailId] = ids
    const resumed = await collect(
      parent.agent.run(undefined, {
        resume: saved,
        approvals: approve(request, { [String(payId)]: true, [String(mailId)]: false }),
      }),
    )
    expect(seen).toEqual([`pay:${childRuns[0]}:1:0`])
    expect(finishedIn(resumed)).toEqual({
      type: 'run.finished',
      stopReason: 'end',
      output: 'Paid, not mailed.',
    })
    const charges = [...usageIn(events), ...usageIn(resumed)]
    expect(charges.filter((usage) => usage.outputTokens === 3)).toHaveLength(1)
    expect(charges.filter((usage) => usage.outputTokens === 7)).toHaveLength(1)
    // The denied mail call was refused inside the child.
    expect(first.model.requests[1]?.messages.at(-1)).toMatchObject({
      role: 'tool',
      content: [{ kind: 'value' }, { kind: 'denied' }],
    })

    // The same asks declined: no child tool runs, and the child is not resumed.
    seen.length = 0
    const second = approvalsChild()
    const declining = parentOf(
      agentTool({
        name: 'delegate',
        description: 'Delegates.',
        effect: 'write',
        child: second.factory,
      }),
      [delegate(), textTurn('Not done.')],
    )
    const declinedHandle = declining.agent.run('Go.')
    const declinedEvents = await collect(declinedHandle)
    const declinedAsk = interrupted(declinedEvents, (await declinedHandle.result).state)
    const declined = await collect(
      declining.agent.run(undefined, {
        resume: declinedAsk.saved,
        approvals: decline(declinedAsk.request),
      }),
    )
    expect(resultsIn(declined)[0]).toMatchObject({ callId: 'p1', kind: 'denied' })
    expect(seen).toEqual([])
    expect(second.model.requests).toHaveLength(1)
    expect(finishedIn(declined)).toMatchObject({ stopReason: 'end', output: 'Not done.' })

    // A returned elicitation: its own form is forwarded, and the tool receives the content.
    const answers: unknown[] = []
    const form = {
      type: 'object',
      properties: { city: { type: 'string' } },
      required: ['city'],
    }
    const askCity = childTool('ask_city', 'read', seen, {
      execute: (_input, ctx) => {
        if (ctx.answer === undefined)
          return toolElicitation({ message: 'Which city?', requestedSchema: form })
        answers.push(ctx.answer)
        return 'noted'
      },
    })
    const asking = childOf(
      [callTurn([['c1', 'ask_city', {}]], segment1), textTurn('Booked in Paris.', segment2)],
      [askCity],
    )
    const elicit = parentOf(
      agentTool({
        name: 'delegate',
        description: 'Delegates.',
        effect: 'read',
        child: asking.factory,
      }),
      [delegate()],
      true,
    )
    const elicitHandle = elicit.agent.run('Go.')
    const elicitEvents = await collect(elicitHandle)
    const elicitAsk = interrupted(elicitEvents, (await elicitHandle.result).state)
    expect(elicitAsk.request.elicitation).toEqual({ message: 'Which city?', requestedSchema: form })
    const elicitResumed = await collect(
      elicit.agent.run(undefined, {
        resume: elicitAsk.saved,
        approvals: approve(elicitAsk.request, { city: 'Paris' }),
      }),
    )
    expect(answers).toEqual([{ city: 'Paris' }])
    expect(finishedIn(elicitResumed)).toMatchObject({
      stopReason: 'end',
      output: 'Booked in Paris.',
    })

    // A beforeModel hook's interrupt: described by its reason only.
    let checked = false
    const gate: Middleware = {
      beforeModel: () => {
        if (checked) return { kind: 'proceed' }
        checked = true
        return { kind: 'interrupt', reason: 'Check the spending first' }
      },
    }
    const hooked = childOf([textTurn('Checked.', segment2)], [], [gate])
    const hook = parentOf(
      agentTool({
        name: 'delegate',
        description: 'Delegates.',
        effect: 'read',
        child: hooked.factory,
      }),
      [delegate()],
      true,
    )
    const hookHandle = hook.agent.run('Go.')
    const hookAsk = interrupted(await collect(hookHandle), (await hookHandle.result).state)
    const hookProperties = hookAsk.request.elicitation?.requestedSchema.properties ?? {}
    const [hookField, ...more] = Object.entries(hookProperties)
    expect(more).toEqual([])
    expect(hookField?.[1]).toMatchObject({
      type: 'boolean',
      description: 'Check the spending first',
    })
    const hookResumed = await collect(
      hook.agent.run(undefined, {
        resume: hookAsk.saved,
        approvals: approve(hookAsk.request, { [String(hookField?.[0])]: true }),
      }),
    )
    expect(finishedIn(hookResumed)).toMatchObject({ stopReason: 'end', output: 'Checked.' })

    // An elicitation and an approval pending together: a flat form cannot hold both.
    const mixed = childOf(
      [
        callTurn([
          ['c1', 'ask_city', {}],
          ['c2', 'pay', {}],
        ]),
      ],
      [askCity, pay],
    )
    const mixedParent = parentOf(
      agentTool({
        name: 'delegate',
        description: 'Delegates.',
        effect: 'read',
        child: mixed.factory,
      }),
      [delegate(), textTurn('Gave up.')],
    )
    const mixedEvents = await collect(mixedParent.agent.run('Go.'))
    expect(interruptsIn(mixedEvents)).toEqual([])
    expect(resultsIn(mixedEvents)[0]).toMatchObject({
      kind: 'error',
      output: { code: 'tool_failed' },
    })
  })
})

describe('agentTool: ids, events and context', () => {
  /** A save port double: it records each save, and loses the one `kill` picks and all after. */
  function savePort(journal: readonly JournalEntry[], kill: (save: Save) => boolean = () => false) {
    const saves: Save[] = []
    let dead = false
    const port: SavePort = {
      journal,
      save: async (save) => {
        if (dead || kill(save)) {
          dead = true
          return { kind: 'lost' }
        }
        saves.push(save)
        return { kind: 'ok' }
      },
    }
    const entries = () => {
      const byKey = new Map(journal.map((entry) => [entry.key, entry]))
      for (const save of saves) if ('entry' in save) byKey.set(save.entry.key, save.entry)
      return [...byKey.values()]
    }
    const checkpoint = () =>
      saves.findLast(
        (save): save is Extract<Save, { state: SerializedRunState }> =>
          'state' in save && save.point !== 'end',
      )?.state
    return { port, entries, checkpoint }
  }

  it("FR-CTX23: given a durable parent killed after its agent tool's journal entry began, a child factory that uses its ids, and the agent tool with effect external, then read, when the run is recovered, then the child's run id and its tools' idempotency keys are equal across the two executions and derive from the parent call's idempotencyKey", async () => {
    for (const effect of ['external', 'read'] as const) {
      const runIds: string[] = []
      const parentKeys: string[] = []
      const seen: string[] = []
      // A process's parent model: the first one delegates; after the crash it only answers.
      const build = (script: readonly Turn[] = [textTurn('Parent done.')]) => {
        const child = (ids: IdGen) =>
          defineAgent({
            name: 'child',
            model: fakeModel([callTurn([['c1', 'look', {}]]), textTurn('done')]),
            tools: [childTool('look', 'read', seen)],
            budget: { maxSteps: 3 },
            ids,
          })
        const tool = agentTool({
          name: 'delegate',
          description: 'Delegates.',
          effect,
          child,
          onEvent: (event) => {
            if (event.type === 'run.started') runIds.push(event.runId)
          },
        })
        const recording: typeof tool = {
          ...tool,
          execute: (input, ctx) => {
            parentKeys.push(ctx.idempotencyKey)
            return tool.execute(input, ctx)
          },
        }
        return parentOf(recording, script).agent
      }

      // The first process dies at the save after the child ran: the settle of an external tool,
      // the next checkpoint of a read one.
      const killed = savePort([], (save) => seen.length > 0 && save.point !== 'begin')
      await collect(build([delegate()]).run('Go.', { durable: killed.port }))
      expect(seen).toHaveLength(1)
      const checkpoint = killed.checkpoint() ?? failure('no checkpoint')

      const recovering = savePort(killed.entries())
      const recovered = await collect(
        build().run(undefined, { resume: checkpoint, durable: recovering.port }),
      )
      if (effect === 'external') {
        const [unknown] = interruptsIn(recovered)
        expect(unknown?.request.outcomeUnknown).toBeDefined()
        const state = recovering.checkpoint() ?? failure('no interrupt state')
        const retrying = savePort(recovering.entries())
        const approvals: Approvals = { [unknown?.request.requestId ?? '']: { answer: 'approved' } }
        await collect(build().run(undefined, { resume: state, approvals, durable: retrying.port }))
      }

      expect(seen).toHaveLength(2)
      expect(parentKeys).toHaveLength(2)
      expect(parentKeys[1]).toBe(parentKeys[0])
      expect(runIds).toHaveLength(2)
      expect(runIds[1]).toBe(runIds[0])
      expect(runIds[0]?.startsWith(`${parentKeys[0]}:`)).toBe(true)
      expect(seen[1]).toBe(seen[0])
      expect(seen[0]).toBe(`look:${runIds[0]}:1:0`)
    }
  })

  it("FR-CTX24: given agentTool with onEvent and a context mapping that adds a depth counter, when the parent runs, then onEvent receives every child event in order, the parent's stream holds none of them, and the child's tools receive the mapped context", async () => {
    const contexts: unknown[] = []
    const look: Tool<unknown, { readonly depth: number }> = {
      name: 'look',
      description: 'Looks.',
      inputSchema: { type: 'object' },
      effect: 'read',
      execute: (_input, ctx) => {
        contexts.push(ctx.context)
        return 'seen'
      },
    }
    const childModel = fakeModel([callTurn([['c1', 'look', {}]]), textTurn('done')])
    const childEvents: AgentEvent[] = []
    const tool = agentTool<{ readonly depth: number }, { readonly depth: number }>({
      name: 'delegate',
      description: 'Delegates.',
      effect: 'read',
      child: (ids) =>
        defineAgent<{ readonly depth: number }>({
          name: 'child',
          model: childModel,
          tools: [look],
          budget: { maxSteps: 3 },
          ids,
        }),
      context: (ctx) => ({ depth: ctx.context.depth + 1 }),
      onEvent: (event) => childEvents.push(event),
    })
    const parent = defineAgent<{ readonly depth: number }>({
      name: 'parent',
      model: fakeModel([delegate(), textTurn('Parent done.')]),
      tools: [tool],
      budget: { maxSteps: 3 },
    })
    const parentEvents = await collect(parent.run('Go.', { context: { depth: 0 } }))

    expect(contexts).toEqual([{ depth: 1 }])
    expect(childEvents.map((event) => event.type)).toEqual([
      'run.started',
      'step.started',
      'usage',
      'tool.call',
      'tool.result',
      'step.started',
      'text.delta',
      'usage',
      'run.finished',
    ])
    const childRun = childEvents[0]?.type === 'run.started' ? childEvents[0].runId : ''
    expect(JSON.stringify(parentEvents)).not.toContain(childRun)
    expect(parentEvents.filter((event) => event.type === 'run.started')).toHaveLength(1)
    expect(resultsIn(parentEvents).map((result) => result.name)).toEqual(['delegate'])
  })
})

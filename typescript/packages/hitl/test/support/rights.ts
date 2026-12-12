// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// One run whose approved calls need a right (ADR 0030, section 5): process after process over the
// same stores, each killed at a named boundary when asked, with a rights service that allows,
// refuses or fails. The oracles are the log of the outside service (`effects`), the log of the
// rights service (`checks`) and what the model reads (`read`), never the stores under test.
import type {
  AgentEvent,
  ApprovalAnswer,
  ApprovalRecord,
  ApprovalRequest,
  AuthorizationRef,
  AuthorizeRequest,
  CallApproval,
  Decision,
  JsonValue,
  Message,
  ModelPort,
  PartyRef,
  RunParties,
  SavePort,
  SerializedRunState,
  Tool,
  ToolContext,
} from '@lugos/core'
import { defineAgent, toolElicitation } from '@lugos/core'
import { sequentialIds } from '@lugos/testing'
import {
  createApprovals,
  type InterruptEvent,
  memoryApprovalStore,
  memoryRunStore,
} from '../../src/index.ts'
import { movableClock } from './runs.ts'

/** What the rights service answers; `odd` is no decision, and `hang` never answers. */
export type Right = 'allow' | 'refuse' | 'down' | 'odd' | 'hang'

export type ToolName = 'ticket' | 'pay' | 'look' | 'form' | 'ask' | 'twice' | 'free' | 'again'
export type Call = readonly [callId: string, tool: ToolName, input?: JsonValue]
/** One execution that reached the outside service, with what the tool received. */
export type Effect = {
  readonly callId: string
  readonly input: unknown
  readonly answer: JsonValue | undefined
  readonly carry: JsonValue | undefined
  readonly approval: CallApproval | undefined
  /** Whether the store held a begin of the call: a `read` tool saves none. */
  readonly begun: boolean
  /** The time of the effect. */
  readonly at: number
}
/** An answer, and the references that come with it. */
export type Given = ApprovalAnswer & {
  readonly approver?: PartyRef
  readonly authorization?: AuthorizationRef
}

export const LEASE = 1_000
export const FORM = {
  message: 'Which one?',
  requestedSchema: { type: 'object', properties: { n: { type: 'integer' } }, required: ['n'] },
}
const TOOLS: Readonly<Record<ToolName, Partial<Tool>>> = {
  ticket: { effect: 'external', needsApproval: true },
  pay: { effect: 'external', needsApproval: true, idempotent: true },
  look: { effect: 'read', needsApproval: true },
  /** Asks its form before it starts. */
  form: { effect: 'write', elicitation: () => FORM },
  /** Asks its form while it runs, with a carry. */
  ask: { effect: 'write' },
  /** Asks its form before it starts, then the very same one while it runs, with no carry. */
  twice: { effect: 'write', elicitation: () => FORM },
  free: { effect: 'external' },
  again: { effect: 'external', idempotent: true },
}

export type LabOptions = {
  readonly calls: readonly Call[]
  /** Runs in a run store, under leases (default true). */
  readonly durable?: boolean
  readonly parallel?: number
  readonly beforeModel?: () => Decision
  readonly beforeTool?: (callId: string) => Decision
  readonly authorizes?: boolean
  readonly timeoutMs?: number
  readonly parties?: RunParties
  readonly signal?: AbortSignal
  /** The application rewrites the reason of every request before it saves the run. */
  readonly reworded?: boolean
}

/** What one process did: how its run ended, or why none ran. */
export type Ended = { readonly end: string; readonly events: readonly AgentEvent[] }

const outputsOf = (message: Message | undefined) =>
  message?.role === 'tool'
    ? message.content.map(({ output }) =>
        output !== null && typeof output === 'object' && 'code' in output ? output.code : output,
      )
    : undefined
const reword = (state: SerializedRunState): SerializedRunState => ({
  ...state,
  approvals: state.approvals.map((request) => ({ ...request, reason: 'your turn' })),
})

export function rightsLab(options: LabOptions) {
  const { calls, durable = true, parallel = 4, timeoutMs = 5_000 } = options
  const clock = movableClock(1_000)
  const approvals = memoryApprovalStore()
  const records = memoryRunStore()
  const runs = { store: records, ids: sequentialIds('lease-'), leaseMs: LEASE }
  const kept = createApprovals({ store: approvals, clock, runs })
  const desk = durable ? kept : createApprovals({ store: approvals, clock })
  const ids = sequentialIds('id-')
  const effects: Effect[] = []
  const forms: string[] = []
  /** Those of them whose tool was not `read` then: the call had begun. */
  const stoppedWrites = new Set<string>()
  const checks: { readonly right: Right; readonly request: AuthorizeRequest }[] = []
  const rights: { [callId: string]: Right | (() => Promise<Right>) } = { all: 'allow' }
  /** What a later deployment changes in a tool, from the next process on. */
  const deployed: { [Name in ToolName]?: Partial<Tool> } = {}
  /** The tools a later deployment removed. */
  const gone = new Set<ToolName>()
  /** What a tool gives after its effect, from now on, in place of its usual value: it may throw. */
  const gives: { [Name in ToolName]?: (ctx: ToolContext) => unknown } = {}
  /** The end tool of the agent, from the next process on. */
  const ending: { tool?: ToolName } = {}
  /** The calls whose begin the store holds. */
  const begun = new Set<string>()
  /** The calls an earlier process may have run: it died after their begin and before their end. */
  const doubtful = new Set<string>()
  const passed: string[] = []
  const read: (readonly unknown[])[] = []
  let modelCalls = 0
  let runId = ''

  /** A call stopped to ask its form. */
  const stopped = (name: ToolName, callId: string) => {
    forms.push(callId)
    if ({ ...TOOLS[name], ...deployed[name] }.effect !== 'read') stoppedWrites.add(callId)
  }

  /** One process: it starts the run, or resumes it, and dies at the boundary `dies`, if any. */
  async function process(resuming: boolean, dies?: string | number): Promise<Ended> {
    const events: AgentEvent[] = []
    let at = 0
    let dead = false
    const running = new Set<string>()
    let die = () => {}
    const died = new Promise<'killed'>((resolve) => {
      die = () => resolve('killed')
    })
    /** Passes a boundary, or never returns once the process is dead. */
    const pass = async (name: string) => {
      const mine = dies === name || dies === at++
      if (mine && !dead) {
        dead = true
        die()
      }
      if (dead) return new Promise<void>(() => {})
      passed.push(name)
    }
    const mortal = (port: SavePort): SavePort => ({
      ...port,
      async save(save) {
        await pass(`before ${save.point}`)
        const saved = await port.save(
          options.reworded && save.point === 'interrupt'
            ? { ...save, state: reword(save.state) }
            : save,
        )
        if (save.point === 'begin' || save.point === 'settle') {
          const callId = calls[Number(save.entry.key.split(':').at(-1))]?.[0] ?? ''
          if (save.point === 'begin') {
            begun.add(callId)
            running.add(callId)
          } else running.delete(callId)
        }
        await pass(`after ${save.point}`)
        return saved
      },
    })
    const model: ModelPort = {
      id: 'fake:rights',
      async *stream({ messages }) {
        modelCalls++
        const results = outputsOf(messages.at(-1))
        if (results) read.push(results)
        const usage = { inputTokens: 1, outputTokens: 1 }
        if (results) {
          yield { type: 'text-delta', delta: 'ok' }
          yield { type: 'finish', finishReason: { unified: 'stop' }, usage }
          return
        }
        for (const [callId, name, input = { n: 1 }] of calls) {
          yield { type: 'tool-call', callId, name, input: JSON.stringify(input) }
        }
        yield { type: 'finish', finishReason: { unified: 'tool-calls' }, usage }
      },
    }
    const names = [...new Set(calls.map(([, name]) => name))].filter((name) => !gone.has(name))
    const tools = names.map(
      (name): Tool => ({
        description: name,
        inputSchema: { type: 'object' },
        effect: 'external',
        ...TOOLS[name],
        ...deployed[name],
        name,
        async execute(input, ctx) {
          const { callId, answer, carry, approval } = ctx
          if (name === 'ask' && answer === undefined) {
            stopped(name, callId)
            running.delete(callId)
            return toolElicitation(FORM, { round: 1 })
          }
          if (name === 'twice' && !forms.includes(callId)) {
            stopped(name, callId)
            running.delete(callId)
            return toolElicitation(FORM)
          }
          await pass(`before effect ${callId}`)
          effects.push({
            callId,
            input,
            answer,
            carry,
            approval,
            begun: begun.has(callId),
            at: clock.now(),
          })
          await pass(`after effect ${callId}`)
          const give = gives[name] ?? (() => `${name} done`)
          return give(ctx)
        },
      }),
    )
    const { beforeModel, beforeTool } = options
    const agent = defineAgent({
      name: 'a',
      model,
      tools,
      maxParallelTools: parallel,
      middleware: [
        {
          ...(beforeModel && { beforeModel }),
          ...(beforeTool && { beforeTool: (_, call) => beforeTool(call.callId) }),
        },
      ],
      ...(options.authorizes !== false && {
        authorizeTimeoutMs: timeoutMs,
        authorize: async (request) => {
          await pass(`before authorize ${request.callId}`)
          const set = rights[request.callId] ?? rights.all ?? 'allow'
          const right = typeof set === 'function' ? await set() : set
          checks.push({ right, request })
          await pass(`after authorize ${request.callId}`)
          if (right === 'hang') return new Promise(() => {})
          if (right === 'down') throw new Error('rights service down')
          if (right === 'odd') return JSON.parse('{ "kind": "guide", "feedback": "ask later" }')
          return right === 'allow'
            ? { kind: 'proceed' }
            : { kind: 'deny', reason: 'right withdrawn' }
        },
      }),
      budget: { maxSteps: 4 },
      ...(ending.tool && names.includes(ending.tool) && { endOn: ending.tool, streamText: 'held' }),
      clock,
      ids,
    })
    /** Records the requests, with an asker only when a form still waits for one. */
    const record = (interrupts: readonly InterruptEvent[]) => {
      const form = interrupts.some(({ request }) => request.elicitation && !request.held)
      return desk.record(interrupts, {
        assignees: ['u'],
        ttlMs: 1e9,
        ...(form && { asker: 'u' }),
      })
    }
    const { parties, signal } = options
    const live = async (): Promise<string> => {
      let run: AsyncIterable<AgentEvent>
      if (resuming) {
        const ready = await desk.resumeOptions(runId)
        if (!ready.ready) {
          if (!('requests' in ready)) return 'reason' in ready ? ready.reason : 'pending'
          await record(ready.requests)
          return 'recorded'
        }
        await pass('after claim')
        run = agent.run(undefined, {
          resume: ready.resume,
          approvals: ready.approvals,
          ...(ready.durable && { durable: mortal(ready.durable) }),
          ...(signal && { signal }),
        })
      } else {
        const port = durable && kept.durableRun({ parties })
        run = agent.run('go', port ? { durable: mortal(port) } : {})
      }
      let end = 'none'
      for await (const event of run) {
        events.push(event)
        if (event.type === 'run.started') runId = event.runId
        if (event.type === 'run.finished') end = event.stopReason
        if (event.type === 'run.error') end = event.error.code ?? event.error.message
      }
      if (end === 'interrupted') {
        await pass('before record')
        const raised = events.flatMap((event) => (event.type === 'interrupt' ? [event] : []))
        const state = (kept: SerializedRunState) => (options.reworded ? reword(kept) : kept)
        await record(raised.map((event) => ({ ...event, state: state(event.state) })))
        await pass('after record')
      }
      return end
    }
    const end = await Promise.race([died, live()])
    if (end === 'killed') for (const callId of running) doubtful.add(callId)
    return { end, events }
  }

  const asked = ({ events }: Ended): ApprovalRequest[] =>
    events.flatMap((event) => (event.type === 'interrupt' ? [event.request] : []))
  return {
    clock,
    desk,
    approvals,
    records,
    effects,
    /** The calls that returned a form: they had started. */
    forms,
    stoppedWrites,
    checks,
    rights,
    deployed,
    gone,
    gives,
    ending,
    begun,
    doubtful,
    /** The boundaries the processes passed, in order. */
    passed,
    /** What the model read of the batch, once per model call that read it: values or codes. */
    read,
    asked,
    runId: () => runId,
    modelCalls: () => modelCalls,
    start: (dies?: string | number) => process(false, dies),
    /** Resumes in a new process, once the last one's lease has expired. */
    resume(dies?: string | number) {
      clock.set(clock.now() + LEASE)
      return process(true, dies)
    },
    /** Answers every pending request with `given`, or as `given` says for it. */
    async answer(
      given: Given | ((request: ApprovalRecord) => Given) = (record) => ({
        answer: 'approved',
        ...(record.elicitation !== undefined && { content: { n: 7 } }),
      }),
    ) {
      const kinds: string[] = []
      for (const record of await desk.queue({ assignee: 'u' })) {
        const one = typeof given === 'function' ? given(record) : given
        kinds.push((await desk.answer(record.requestId, { ...one, actor: 'u' })).kind)
      }
      return kinds
    },
  }
}

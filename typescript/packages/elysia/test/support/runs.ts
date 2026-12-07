// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Scripted agents behind the plugin: per-run scripted models handed out by `start`, approval
// tools that record what they ran, a clock the test moves (starting at 2200-01-01, so that the
// official client never sees an interrupt as expired), latches, and the plugin's hooks as
// mutable policies a test changes between requests.
import type { AguiActivity, AguiStartContext, Awaitable, InterruptEvent } from '@lugos/ag-ui'
import {
  type AgentEvent,
  type ApprovalAnswer,
  type ApprovalRecord,
  type ApprovalStore,
  type Clock,
  defineAgent,
  type Elicitation,
  type Message,
  type ModelPort,
  type ModelStreamPart,
  type Tool,
} from '@lugos/core'
import {
  type ApprovalDesk,
  askTool,
  createApprovals,
  memoryApprovalStore,
  type RecordOptions,
} from '@lugos/hitl'
import { type FakeModel, fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { Elysia } from 'elysia'
import { type LugosApprovals, lugos } from '../../src/index.ts'
import {
  type App,
  interruptsOf,
  lugosRunIdOf,
  newRunBody,
  rawRequest,
  resumeBody,
  verifiedFrames,
} from './client.ts'

/** 2200-01-01T00:00:00Z: the server's clock wherever the official client drives an interrupt. */
export const FUTURE = Date.UTC(2200, 0, 1)
export const DAY = 86_400_000

/** The caller's context: a marker that tools record. */
export type Ctx = { readonly marker: string }

/** A final text reply streamed in `deltas`. */
export function textTurn(...deltas: readonly string[]): ModelStreamPart[] {
  return [
    ...deltas.map((delta): ModelStreamPart => ({ type: 'text-delta', delta })),
    {
      type: 'finish',
      finishReason: { unified: 'stop' },
      usage: { inputTokens: 4, outputTokens: 2 },
    },
  ]
}

/** A reply that calls each named tool, with the call id `call-<name>` and `input`. */
export function toolTurn(names: readonly string[], input: unknown = { text: 'draft' }) {
  return [
    ...names.map(
      (name): ModelStreamPart => ({
        type: 'tool-call',
        callId: `call-${name}`,
        name,
        input: JSON.stringify(input),
      }),
    ),
    {
      type: 'finish',
      finishReason: { unified: 'tool-calls' },
      usage: { inputTokens: 4, outputTokens: 2 },
    } satisfies ModelStreamPart,
  ]
}

/** A reply that makes each tool call `{ name, input }`, with the call id `call-<name>`. */
export function callTurn(...calls: readonly { readonly name: string; readonly input: unknown }[]) {
  return [
    ...calls.map(
      ({ name, input }): ModelStreamPart => ({
        type: 'tool-call',
        callId: `call-${name}`,
        name,
        input: JSON.stringify(input),
      }),
    ),
    {
      type: 'finish',
      finishReason: { unified: 'tool-calls' },
      usage: { inputTokens: 4, outputTokens: 2 },
    } satisfies ModelStreamPart,
  ]
}

/** An MCP form with a required string, a required integer and an optional single-select. */
export const FORM = {
  type: 'object',
  properties: {
    title: { type: 'string', minLength: 1 },
    copies: { type: 'integer', minimum: 1 },
    format: { type: 'string', enum: ['paper', 'ebook'] },
  },
  required: ['title', 'copies'],
} as const

/** The input of an `ask` call with `FORM`. */
export const ASK = { message: 'Which book, and how many copies?', requestedSchema: FORM }

/** Content that `FORM` accepts. */
export const CONTENT = { title: 'Dune', copies: 2, format: 'paper' }

/**
 * The `ask` tool of `@lugos/hitl`, which records each run of its `execute` in `started` and
 * `ran`, and an `answer` end tool that returns its input.
 */
function askTools(log: { readonly started: string[]; readonly ran: Ran[] }) {
  const ask = askTool()
  const logged: Tool<Elicitation> = {
    ...ask,
    execute(input, ctx) {
      log.started.push(ask.name)
      log.ran.push({ name: ask.name, input, marker: '', aborted: ctx.signal.aborted })
      return ask.execute(input, ctx)
    },
  }
  const answer: Tool<unknown, Ctx> = {
    name: 'answer',
    description: 'Gives the answer.',
    inputSchema: { type: 'object' },
    effect: 'read',
    execute: (input) => input,
  }
  return [logged, answer]
}

/** A clock double that reads the time the test sets. */
export function movableClock(start: number): Clock & { set(time: number): void } {
  let time = start
  return {
    now: () => time,
    set(next) {
      time = next
    },
  }
}

/** A promise the test resolves with `open`. */
export function latch() {
  let open = () => {}
  const promise = new Promise<void>((resolve) => {
    open = resolve
  })
  return { promise, open }
}

/** What an approval tool saw on each run. */
export type Ran = {
  readonly name: string
  readonly input: unknown
  readonly marker: string
  readonly aborted: boolean
}

/**
 * A `write` tool that needs approval. It records each start in `started` and each completion in
 * `ran`, after awaiting `wait` when given.
 */
export function approvalTool(
  name: string,
  log: { readonly started: string[]; readonly ran: Ran[] },
  wait?: Promise<void>,
): Tool<unknown, Ctx> {
  return {
    name,
    description: `Runs ${name}.`,
    inputSchema: { type: 'object' },
    effect: 'write',
    needsApproval: true,
    async execute(input, ctx) {
      log.started.push(name)
      await wait
      log.ran.push({ name, input, marker: ctx.context.marker, aborted: ctx.signal.aborted })
      return `${name} done`
    },
  }
}

/**
 * A model that streams `delta`, then waits until its request's signal aborts and rejects with
 * the signal's reason, as any port does. `waiting` resolves once it waits.
 */
export function hangingModel(delta = 'Thinking') {
  const signals: AbortSignal[] = []
  const waiting = latch()
  const model: ModelPort = {
    id: 'fake:model',
    async *stream(request) {
      signals.push(request.signal)
      yield { type: 'text-delta', delta }
      waiting.open()
      await new Promise((_, reject) => {
        const fail = () => reject(request.signal.reason)
        if (request.signal.aborted) fail()
        request.signal.addEventListener('abort', fail, { once: true })
      })
    },
  }
  return { model, signals, waiting: waiting.promise }
}

/** The tool results the model received, by call id: `kind` and output. */
export function toolResultsSeen(model: FakeModel) {
  const messages: Message[] = model.requests.flatMap((request) => request.messages)
  return Object.fromEntries(
    messages.flatMap((message) =>
      message.role === 'tool'
        ? message.content.map((part) => [part.callId, { kind: part.kind, output: part.output }])
        : [],
    ),
  )
}

export type HarnessSetup = {
  readonly tools?: readonly string[]
  readonly wait?: Promise<void>
  readonly approvals?: boolean
  /** Wraps the memory store the desk uses, for a store double. */
  readonly wrap?: (store: ApprovalStore) => ApprovalStore
  /** Wraps the desk the plugin uses, for a desk double. */
  readonly wrapDesk?: (desk: ApprovalDesk) => ApprovalDesk
  readonly activities?: (event: AgentEvent) => AguiActivity | undefined
  readonly prefix?: string
  /** Also serves the agent `rival`, with tools of the same names that log to `rivalLog`. */
  readonly rival?: boolean
  /** Adds the logged `ask` tool and the `answer` end tool, with `endOn: 'answer'`. */
  readonly ask?: boolean
  /** More tools for `writer`, after the approval tools. */
  readonly extra?: readonly Tool<unknown, Ctx>[]
}

/**
 * An app serving the agent `writer` through the plugin, with a memory approval store and a
 * movable clock at 2200-01-01. Each run takes the next model queued with `next`; the agent's own
 * model has no script, so a run without a queued model fails. The actor is the `x-actor` header,
 * else 401; `actor`, `canAnswer`, `assign` and the `start` refusal on resume are mutable
 * policies.
 */
export function harness(setup: HarnessSetup = {}) {
  const {
    tools = ['publish'],
    wait,
    approvals = true,
    wrap,
    wrapDesk,
    activities,
    prefix = '',
    rival = false,
    ask = false,
    extra = [],
  } = setup
  const clock = movableClock(FUTURE)
  const store = memoryApprovalStore()
  const desk = createApprovals({ store: wrap ? wrap(store) : store, clock })
  const started: string[] = []
  const ran: Ran[] = []
  const log = { started, ran }
  const rivalLog: { readonly started: string[]; readonly ran: Ran[] } = { started: [], ran: [] }
  const queue: ModelPort[] = []
  const starts: boolean[] = []
  const policy: {
    actor: (request: Request) => Awaitable<string | Response>
    canAnswer: (actor: string, record: ApprovalRecord, answer: ApprovalAnswer) => unknown
    assign: (
      events: readonly InterruptEvent[],
      context: { readonly request: Request; readonly actor: string },
    ) => Awaitable<RecordOptions>
    refuseResume?: Response
  } = {
    actor: (request) => request.headers.get('x-actor') ?? new Response(null, { status: 401 }),
    canAnswer: (actor) => actor === 'editor',
    assign: () => ({ assignees: ['editor'], ttlMs: DAY }),
  }
  const writerTools = [
    ...tools.map((name) => approvalTool(name, log, wait)),
    ...(ask ? askTools(log) : []),
    ...extra,
  ]
  const writerConfig = {
    name: 'writer',
    model: fakeModel([]),
    tools: writerTools,
    budget: { maxSteps: 6 },
    clock: fixedClock(0),
    ids: sequentialIds('lugos-'),
  }
  const writer = ask
    ? defineAgent<Ctx>({ ...writerConfig, endOn: 'answer' })
    : defineAgent<Ctx>(writerConfig)
  const others = rival
    ? {
        rival: defineAgent<Ctx>({
          name: 'rival',
          model: fakeModel([]),
          tools: tools.map((name) => approvalTool(name, rivalLog)),
          budget: { maxSteps: 6 },
          clock: fixedClock(0),
          ids: sequentialIds('rival-'),
        }),
      }
    : {}
  const hooks: LugosApprovals = {
    desk: wrapDesk ? wrapDesk(desk) : desk,
    actor: (request) => policy.actor(request),
    canAnswer: (actor, record, answer) => policy.canAnswer(actor, record, answer),
    assign: (events, context) => policy.assign(events, context),
  }
  const start = ({ resuming }: AguiStartContext) => {
    starts.push(resuming)
    if (resuming && policy.refuseResume) return policy.refuseResume
    const model = queue.shift()
    return {
      input: 'Publish the summary.',
      context: { marker: resuming ? 'resumed' : 'new' },
      ...(model === undefined ? {} : { model }),
    }
  }
  const app: App = new Elysia().use(
    lugos<Ctx>({
      agents: { writer, ...others },
      start,
      prefix,
      ...(approvals && { approvals: hooks }),
      ...(activities && { activities }),
    }),
  )

  /** Queues a scripted model for the next run and returns it. */
  const next = (...turns: readonly (readonly ModelStreamPart[])[]) => {
    const model = fakeModel(turns)
    queue.push(model)
    return model
  }

  /**
   * Posts a raw new run as `actor` (default `author`); returns the response, its frames and the
   * interrupts it lists.
   */
  async function newRun(
    runId: string,
    options: { readonly signal?: AbortSignal; readonly actor?: string } = {},
  ) {
    const { signal, actor = 'author' } = options
    const response = await app.handle(
      rawRequest(`${prefix}/agents/writer/runs`, newRunBody(runId), {
        actor,
        ...(signal === undefined ? {} : { signal }),
      }),
    )
    return { response, ...(await framesOf(response)) }
  }

  /** Posts a raw resume as `actor` (default `editor`) to `agent`'s route (default `writer`). */
  async function resume(
    entries: readonly unknown[],
    options: {
      readonly actor?: string | null
      readonly runId?: string
      readonly signal?: AbortSignal
      readonly agent?: string
    } = {},
  ) {
    const { actor = 'editor', runId = 'resume-1', signal, agent = 'writer' } = options
    return app.handle(
      rawRequest(`${prefix}/agents/${agent}/runs`, resumeBody(runId, entries), {
        ...(actor === null ? {} : { actor }),
        ...(signal === undefined ? {} : { signal }),
      }),
    )
  }

  /** Every stored record, as the store holds it. */
  const records = () => store.toJSON().records

  return {
    app,
    store,
    desk,
    clock,
    log,
    rivalLog,
    policy,
    starts,
    queue,
    next,
    newRun,
    resume,
    records,
  }
}

/**
 * The frames of a streamed response, verified by the official client, the interrupts its
 * `RUN_FINISHED` lists and its lugos run id. A refusal has no frames.
 */
export async function framesOf(response: Response) {
  const frames = response.ok ? await verifiedFrames(response) : []
  const finished = frames.find((frame) => String(frame.type) === 'RUN_FINISHED')
  return {
    frames,
    finished,
    interrupts: interruptsOf(frames),
    lugosRunId: lugosRunIdOf(frames),
  }
}

/** A `resolved` resume entry with `payload`. */
export const resolved = (interruptId: string, payload: unknown = { answer: 'approved' }) => ({
  interruptId,
  status: 'resolved',
  payload,
})

/** The run id of a run's events. */
export const runIdOf = (events: readonly AgentEvent[]) =>
  events.flatMap((event) => (event.type === 'run.started' ? [event.runId] : []))[0]

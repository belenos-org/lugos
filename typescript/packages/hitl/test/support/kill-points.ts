// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The kill-point harness (ADR 0008, section 11): a JSON database shared by processes, the
// scenario's ports, and a boundary before and after every port call where a process can be
// killed (`killAt`) or paused (`pauseAt`). Test-only: not exported, not counted.
import type {
  AgentEvent,
  ApprovalStore,
  Clock,
  ConversationExchange,
  ConversationStore,
  IdGen,
  JournalEntry,
  Middleware,
  ModelPort,
  ModelRequest,
  ModelStreamPart,
  RunRecord,
  RunStore,
  SavePort,
  Tool,
  Usage,
} from '@lugos/core'
import { defineAgent } from '@lugos/core'
import type { MemoryApprovalStoreJSON } from '../../src/index.ts'
import { memoryApprovalStore } from '../../src/index.ts'

/** The kind of shell command a port call serves; `store` is a desk's own store call. */
export type CommandKind =
  | 'call-model'
  | 'consult'
  | 'run-tools'
  | 'load-conversation'
  | 'append-conversation'
  | 'save'
  | 'store'

/** One side of one port call: before it reaches the port, or after it answered. */
export type Boundary = {
  readonly side: 'before' | 'after'
  readonly command: CommandKind
  /** `model`, a hook name, `execute:<tool>`, `save:<point>` or `<store>.<method>`. */
  readonly port: string
}

/** Kills (the call never settles) or pauses (it waits for `wake`) a process at boundary `at`. */
export type Stop = { readonly kind: 'kill' | 'pause'; readonly at: number }

/**
 * Everything the processes share, as JSON text only: run records by run id, the approval
 * store's JSON form, and conversations by id.
 */
export type Database = {
  readonly runs: Map<string, string>
  approvals: string
  readonly conversations: Map<string, string>
  /** Serializes the approval store's read, change and write cycles. */
  lock: Promise<void>
}

/** The world outside the processes: what the model was asked and what the tools did. */
export type World = {
  readonly requests: ModelRequest[]
  /** The idempotency key of each `publish.execute`, in order. */
  readonly published: string[]
  /** The fake service behind `notify`: every key it was sent, and one effect per key. */
  readonly sent: string[]
  readonly effects: Set<string>
}

export const AGENT = 'publisher'
export const INPUT = 'Publish the review and notify the subscribers.'
export const THREAD = 'thread-1'
export const ANSWER = 'Published and notified.'

export function jsonDatabase(): Database {
  const empty: MemoryApprovalStoreJSON = { runs: [], records: [] }
  return {
    runs: new Map(),
    approvals: JSON.stringify(empty),
    conversations: new Map(),
    lock: Promise.resolve(),
  }
}

export function emptyWorld(): World {
  return { requests: [], published: [], sent: [], effects: new Set() }
}

/** The run record the database holds, parsed from its text. */
export function readRecord(db: Database, runId: string): RunRecord | undefined {
  const text = db.runs.get(runId)
  if (text === undefined) return undefined
  const record: RunRecord = JSON.parse(text)
  return record
}

/** A run store over the database's text: each method reads, decides and writes in one turn. */
export function jsonRunStore(db: Database): RunStore {
  const keep = (record: RunRecord) => db.runs.set(record.runId, JSON.stringify(record))
  return {
    async create(record) {
      if (db.runs.has(record.runId)) return { kind: 'conflict' }
      keep(record)
      return { kind: 'ok' }
    },
    async load(runId) {
      return readRecord(db, runId)
    },
    async acquire(runId, version, lease, now) {
      const record = readRecord(db, runId)
      if (record === undefined) return { kind: 'missing' }
      const free = record.lease === undefined || record.lease.expiresAt <= now
      if (record.version !== version || record.status === 'ended' || !free) {
        return { kind: 'conflict', record }
      }
      const acquired: RunRecord = { ...record, version: version + 1, lease, status: 'running' }
      keep(acquired)
      return { kind: 'ok', record: acquired }
    },
    async write(runId, lease, update) {
      const record = readRecord(db, runId)
      if (
        record === undefined ||
        record.status === 'ended' ||
        record.lease?.owner !== lease.owner ||
        record.version !== lease.version
      ) {
        return { kind: 'lost' }
      }
      const { entry, expiresAt, ...fields } = update
      const journal = entry === undefined ? record.journal : withEntry(record.journal, entry)
      const { lease: _held, ...rest } = record
      const renewed = expiresAt === null ? {} : { lease: { owner: lease.owner, expiresAt } }
      keep({ ...rest, ...fields, journal, ...renewed })
      return { kind: 'ok' }
    },
  }
}

function withEntry(journal: readonly JournalEntry[], entry: JournalEntry): JournalEntry[] {
  return journal.some((each) => each.key === entry.key)
    ? journal.map((each) => (each.key === entry.key ? entry : each))
    : [...journal, entry]
}

/** An approval store that parses the database's text at each call and writes it back. */
export function jsonApprovalStore(db: Database): ApprovalStore {
  function using<T>(work: (store: ApprovalStore) => Promise<T>): Promise<T> {
    const done = db.lock.then(async () => {
      const store = memoryApprovalStore.fromJSON(JSON.parse(db.approvals))
      const value = await work(store)
      db.approvals = JSON.stringify(store.toJSON())
      // Only JSON leaves the store: no reference to its records.
      const copy: T = value === undefined ? value : JSON.parse(JSON.stringify(value))
      return copy
    })
    db.lock = done.then(
      () => undefined,
      () => undefined,
    )
    return done
  }
  return {
    saveRun: (runId, state) => using((store) => store.saveRun(runId, state)),
    loadRun: (runId) => using((store) => store.loadRun(runId)),
    claimRun: (runId, version) => using((store) => store.claimRun(runId, version)),
    put: (record) => using((store) => store.put(record)),
    get: (requestId) => using((store) => store.get(requestId)),
    answer: (requestId, version, update) =>
      using((store) => store.answer(requestId, version, update)),
    pendingFor: (query) => using((store) => store.pendingFor(query)),
    forRun: (runId) => using((store) => store.forRun(runId)),
  }
}

/** A conversation store over the database's text, keeping one exchange per run id. */
export function jsonConversationStore(db: Database): ConversationStore {
  const read = (id: string): ConversationExchange[] => JSON.parse(db.conversations.get(id) ?? '[]')
  return {
    async load(id, { last }) {
      return read(id).slice(-last)
    },
    async append(id, exchange) {
      const stored = read(id)
      if (stored.some((each) => each.runId === exchange.runId)) return
      db.conversations.set(id, JSON.stringify([...stored, exchange]))
    },
  }
}

/** The scenario's replies: step 1 calls the three tools in one batch, step 2 answers. */
function replyTo(request: ModelRequest): ModelStreamPart[] {
  const usage = { inputTokens: 10, outputTokens: 5 }
  if (request.messages.at(-1)?.role === 'tool') {
    return [
      { type: 'text-delta', delta: ANSWER },
      { type: 'finish', finishReason: { unified: 'stop' }, usage },
    ]
  }
  return [
    { type: 'tool-call', callId: 'c-search', name: 'search', input: '{"q":"review"}' },
    { type: 'tool-call', callId: 'c-publish', name: 'publish', input: '{"id":"review-1"}' },
    { type: 'tool-call', callId: 'c-notify', name: 'notify', input: '{"list":"subscribers"}' },
    { type: 'finish', finishReason: { unified: 'tool-calls' }, usage },
  ]
}

/** One process: its boundaries, and the ports it reaches through them. */
export type Process = {
  readonly boundaries: readonly Boundary[]
  /** Resolves once the process reached its stop boundary. */
  readonly halted: Promise<void>
  /** Opens a paused process's latch: the paused call and every later one continue. */
  wake(): void
  readonly model: ModelPort
  readonly middleware: Middleware
  readonly runs: RunStore
  readonly approvals: ApprovalStore
  readonly conversations: ConversationStore
  tools(publishNeedsApproval: boolean): Tool[]
  /** Wraps a save port, so that each save has its two boundaries. */
  durable(port: SavePort): SavePort
}

/** Starts a process over the database and the world, stopped at `stop` when given. */
export function startProcess(db: Database, world: World, stop?: Stop): Process {
  const boundaries: Boundary[] = []
  let halt = () => {}
  const halted = new Promise<void>((resolve) => {
    halt = resolve
  })
  let wake = () => {}
  const latch = new Promise<void>((resolve) => {
    wake = resolve
  })
  const never = new Promise<void>(() => {})

  async function cross(boundary: Boundary): Promise<void> {
    boundaries.push(boundary)
    if (stop === undefined || boundaries.length < stop.at) return
    if (boundaries.length === stop.at) halt()
    await (stop.kind === 'kill' ? never : latch)
  }
  async function around<T>(command: CommandKind, port: string, call: () => Promise<T>) {
    await cross({ side: 'before', command, port })
    const value = await call()
    await cross({ side: 'after', command, port })
    return value
  }

  const proceed = { kind: 'proceed' } as const
  const hook = (name: string) => () => around('consult', name, async () => proceed)
  const runs = jsonRunStore(db)
  const approvals = jsonApprovalStore(db)
  const conversations = jsonConversationStore(db)
  const store = <T>(port: string, call: () => Promise<T>) => around('store', port, call)

  return {
    boundaries,
    halted,
    wake,
    model: {
      id: 'test:publisher',
      async *stream(request) {
        const parts = await around('call-model', 'model', async () => {
          world.requests.push(request)
          return replyTo(request)
        })
        yield* parts
      },
    },
    middleware: {
      beforeModel: hook('beforeModel'),
      afterModel: hook('afterModel'),
      beforeTool: hook('beforeTool'),
      afterTool: hook('afterTool'),
    },
    runs: {
      create: (record) => store('runs.create', () => runs.create(record)),
      load: (runId) => store('runs.load', () => runs.load(runId)),
      acquire: (runId, version, lease, now) =>
        store('runs.acquire', () => runs.acquire(runId, version, lease, now)),
      write: (runId, lease, update) => store('runs.write', () => runs.write(runId, lease, update)),
    },
    approvals: {
      saveRun: (runId, state) => store('approvals.saveRun', () => approvals.saveRun(runId, state)),
      loadRun: (runId) => store('approvals.loadRun', () => approvals.loadRun(runId)),
      claimRun: (runId, version) =>
        store('approvals.claimRun', () => approvals.claimRun(runId, version)),
      put: (record) => store('approvals.put', () => approvals.put(record)),
      get: (requestId) => store('approvals.get', () => approvals.get(requestId)),
      answer: (requestId, version, update) =>
        store('approvals.answer', () => approvals.answer(requestId, version, update)),
      pendingFor: (query) => store('approvals.pendingFor', () => approvals.pendingFor(query)),
      forRun: (runId) => store('approvals.forRun', () => approvals.forRun(runId)),
    },
    conversations: {
      load: (id, query) =>
        around('load-conversation', 'conversations.load', () => conversations.load(id, query)),
      append: (id, exchange) =>
        around('append-conversation', 'conversations.append', () =>
          conversations.append(id, exchange),
        ),
    },
    tools: (publishNeedsApproval) => [
      {
        name: 'search',
        description: 'Searches the reviews.',
        inputSchema: { type: 'object' },
        effect: 'read',
        execute: () => around('run-tools', 'execute:search', async () => 'three reviews'),
      },
      {
        name: 'publish',
        description: 'Publishes a review.',
        inputSchema: { type: 'object' },
        effect: 'write',
        needsApproval: publishNeedsApproval,
        execute: (_input, ctx) =>
          around('run-tools', 'execute:publish', async () => {
            world.published.push(ctx.idempotencyKey)
            return 'published'
          }),
      },
      {
        name: 'notify',
        description: 'Notifies the subscribers.',
        inputSchema: { type: 'object' },
        effect: 'external',
        idempotent: true,
        execute: (_input, ctx) =>
          around('run-tools', 'execute:notify', async () => {
            world.sent.push(ctx.idempotencyKey)
            world.effects.add(ctx.idempotencyKey)
            return 'notified'
          }),
      },
    ],
    durable: (port) => ({
      journal: port.journal,
      save: (save) => around('save', `save:${save.point}`, () => port.save(save)),
    }),
  }
}

/** The scenario's agent in a process: `maxSteps: 3`, the proceeding middleware, the tools. */
export function scenarioAgent(
  process: Process,
  options: { readonly clock: Clock; readonly ids: IdGen; readonly publishNeedsApproval?: boolean },
) {
  return defineAgent({
    name: AGENT,
    model: process.model,
    tools: process.tools(options.publishNeedsApproval ?? false),
    middleware: [process.middleware],
    budget: { maxSteps: 3 },
    clock: options.clock,
    ids: options.ids,
  })
}

/**
 * Consumes a run in the background: `events` fills as events come; `done` settles when the
 * run's stream ends, never for a killed process.
 */
export function consume(events: AsyncIterable<AgentEvent>): {
  readonly events: AgentEvent[]
  readonly done: Promise<AgentEvent[]>
} {
  const seen: AgentEvent[] = []
  const done = (async () => {
    for await (const event of events) seen.push(event)
    return seen
  })()
  return { events: seen, done }
}

/** Waits for a run to end or its process to halt; `halted` is true when it halted first. */
export async function untilEndOrHalt(
  run: { readonly done: Promise<AgentEvent[]> },
  process: Process,
): Promise<boolean> {
  return Promise.race([run.done.then(() => false), process.halted.then(() => true)])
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

/** The sum of the `usage` events of every execution, `estimated` when any was. */
export function summedUsage(executions: readonly (readonly AgentEvent[])[]): Usage {
  let inputTokens = 0
  let outputTokens = 0
  let estimated = false
  for (const event of executions.flat()) {
    if (event.type !== 'usage') continue
    inputTokens += event.usage.inputTokens
    outputTokens += event.usage.outputTokens
    estimated ||= event.usage.estimated === true
  }
  return estimated ? { inputTokens, outputTokens, estimated } : { inputTokens, outputTokens }
}

/** The outcome an execution's terminal event gives: its stop reason and output, or its error. */
export function outcomeOf(events: readonly AgentEvent[]) {
  const last = events.at(-1)
  if (last?.type === 'run.finished') {
    return last.output === undefined
      ? { stopReason: last.stopReason }
      : { stopReason: last.stopReason, output: last.output }
  }
  return last?.type === 'run.error' ? { error: last.error } : undefined
}

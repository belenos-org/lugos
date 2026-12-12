// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The run fixtures of the cross-language suite (ADR 0018, section 5): a durable run that moves
// between processes. The writing part runs a scenario as a new durable run up to its interrupt,
// its kill point or its abort, and gives the record the run store then holds; the resumed part
// loads a record into a fresh store and resumes, recovers or reloads it as a second process
// would. Both run under the gates of `events.ts`, and a run fixture must be exact.
import { setImmediate } from 'node:timers'
import {
  type AgentEvent,
  type ApprovalAnswer,
  type Approvals,
  type Budget,
  type ContentPart,
  type ConversationExchange,
  type Decision,
  defineAgent,
  type Effect,
  type JournalEntry,
  type JsonValue,
  type Lease,
  type ModelStreamPart,
  type RunInput,
  type RunRecord,
  type RunResult,
  type RunStore,
  type RunWrite,
  type Save,
  type SavePort,
  type Tool,
  type ToolErrorCode,
  toolContent,
  toolElicitation,
  toolError,
} from '@lugos/core'
import { memoryRunStore } from '@lugos/hitl'
import { fixedClock, memoryConversationStore, sequentialIds } from '@lugos/testing'
import { canonicalize } from './canonical.ts'
import { gates, type Orders, orderPairs, samePhase, scripted } from './events.ts'
import { checkSchema } from './schema.ts'

/**
 * One call's outcome in one process; with `abort`, it fires the run's signal as it starts. A
 * `content` outcome is tool content (ADR 0025 §4).
 */
export type RunCall = (
  | { readonly value: JsonValue }
  | { readonly content: readonly ContentPart[]; readonly output: JsonValue }
  | { readonly error: { readonly code: ToolErrorCode; readonly message: string } }
  | { readonly throw: string }
  | {
      readonly elicitation: {
        readonly message: string
        readonly requestedSchema: { readonly [key: string]: JsonValue }
      }
      readonly carry?: JsonValue
    }
) & { readonly abort?: true }

/** A stub tool's definition, the same in both processes unless `resume.tools` says otherwise. */
export type RunTool = {
  readonly name: string
  readonly description: string
  readonly inputSchema: { readonly [key: string]: JsonValue }
  readonly effect: Effect
  readonly idempotent?: boolean
  readonly needsApproval?: boolean
}

type Clock = { readonly start: number; readonly step: number }

/** What one process runs: its model turns, its calls' outcomes, its clock, ids and lease. */
type Segment = {
  readonly turns: readonly (readonly ModelStreamPart[])[]
  readonly calls: { readonly [callId: string]: RunCall }
  readonly clock: Clock
  readonly ids: { readonly prefix: string }
  readonly lease: { readonly owner: string; readonly clock: Clock }
}

/** The save points after which the writing process can die. */
export type KillPoint = 'created' | 'model' | 'reply' | 'begin' | 'settle'

/** A whole run case, in the closed vocabulary of `conformance/schema/runs.schema.json`. */
export type RunSetup = {
  readonly agent: {
    readonly name: string
    readonly instructions?: string
    readonly budget: Budget
    readonly maxParallelTools?: number
  }
  readonly model: string
  readonly tools: readonly RunTool[]
  readonly lease: { readonly ms: number }
  readonly conversation?: {
    readonly id: string
    readonly history: readonly ConversationExchange[]
  }
  readonly write: Segment & { readonly input: RunInput; readonly kill?: KillPoint }
  readonly resume: Segment & {
    readonly answers: readonly { readonly [callId: string]: ApprovalAnswer }[]
    /** What the process's `beforeTool` hook decides, by tool call id; any other call proceeds. */
    readonly beforeTool?: { readonly [callId: string]: Decision }
    /** The process's own tools, when a deployment changed them; else the case's. */
    readonly tools?: readonly RunTool[]
    /** The process's end tool, when a deployment made one of its tools the end tool. */
    readonly endOn?: string
  }
}

export type RunScenario = {
  /** The reference test file the case reproduces an entry of. */
  readonly source: string
  /** The fixture's folder name. */
  readonly case: string
  /** The snapshot entry. */
  readonly title: string
  readonly setup: RunSetup
}

/** A conversation store's exchanges for one id: `conversation.json`, `final-conversation.json`. */
export type ConversationFile = {
  readonly id: string
  readonly exchanges: readonly ConversationExchange[]
}

/** One execution of a stub tool, as the tool recorded it. */
export type Execution = {
  readonly tool: string
  readonly callId: string
  readonly key: string
  readonly input: unknown
  readonly answer?: JsonValue
}

/** The stub tools of one process, gated, recording each execution and the abort's order. */
function stubTools(
  setup: RunSetup,
  segment: Segment,
  gate: <Context>(tool: Tool<unknown, Context>) => Tool<unknown, Context>,
  hooks: {
    readonly executions: Execution[]
    readonly log: string[]
    readonly abort: () => void
    readonly settled: Promise<void>[]
  },
): Tool[] {
  const deployed = segment === setup.resume ? setup.resume.tools : undefined
  return (deployed ?? setup.tools).map((stub) =>
    gate({
      ...stub,
      async execute(input, ctx) {
        const call = segment.calls[ctx.callId]
        if (call === undefined) throw new Error(`no outcome for call ${ctx.callId}`)
        hooks.executions.push({
          tool: stub.name,
          callId: ctx.callId,
          key: ctx.idempotencyKey,
          input,
          ...(ctx.answer !== undefined && { answer: ctx.answer }),
        })
        if (call.abort) {
          hooks.log.push(`execute ${stub.name}`)
          hooks.abort()
          // The run ends at once: by the next macrotask its result has resolved.
          const late = new Promise<void>((settle) => setImmediate(settle))
          hooks.settled.push(late)
          await late
          hooks.log.push(`settled ${stub.name}`)
        }
        if ('value' in call) return call.value
        if ('content' in call) return toolContent(call.content, call.output)
        if ('error' in call) return toolError(call.error.code, call.error.message)
        if ('elicitation' in call) return toolElicitation(call.elicitation, call.carry)
        throw new Error(call.throw)
      },
    }),
  )
}

/** The agent of one process. */
function agentOf(setup: RunSetup, segment: Segment, tools: Tool[]) {
  const { beforeTool: decisions, endOn } = segment === setup.resume ? setup.resume : {}
  return defineAgent({
    ...setup.agent,
    ...(decisions && {
      middleware: [{ beforeTool: (_, call) => decisions[call.callId] ?? { kind: 'proceed' } }],
    }),
    ...(endOn && { endOn }),
    model: scripted(setup.model, segment.turns),
    tools,
    clock: fixedClock(segment.clock.start, segment.clock.step),
    ids: sequentialIds(segment.ids.prefix),
  })
}

const LOST = { kind: 'lost' } as const

/**
 * The save port of one process over a run store, as `resume.json`'s schema states it: a new run's
 * port (no `runId`) creates the record at its created save, at `lease.version`, under the lease;
 * every later save writes under the lease and renews it to the clock's now plus `leaseMs`, except
 * the interrupt and end saves, which release it. A resumed run's port refuses a created save.
 */
function savePort(
  runs: { readonly store: RunStore; readonly leaseMs: number },
  clock: { now(): number },
  lease: Omit<Lease, 'expiresAt'>,
  journal: readonly JournalEntry[],
  runId?: string,
): SavePort {
  let id = runId
  return {
    journal,
    async save(save) {
      const expiresAt = clock.now() + runs.leaseMs
      if (save.point !== 'created') {
        return id === undefined ? LOST : runs.store.write(id, lease, writeOf(save, expiresAt))
      }
      if (id !== undefined) return LOST
      id = save.state.runId
      const record: RunRecord = {
        runId: id,
        state: save.state,
        status: 'running',
        version: lease.version,
        lease: { owner: lease.owner, expiresAt },
        journal: [],
      }
      return (await runs.store.create(record)).kind === 'ok' ? { kind: 'ok' } : LOST
    },
  }
}

function writeOf(save: Exclude<Save, { readonly point: 'created' }>, expiresAt: number): RunWrite {
  switch (save.point) {
    case 'begin':
    case 'settle':
      return { entry: save.entry, expiresAt }
    case 'interrupt':
      return { state: save.state, status: 'interrupted', expiresAt: null }
    case 'end':
      return { state: save.state, status: 'ended', end: save.end, expiresAt: null }
    default:
      return { state: save.state, expiresAt }
  }
}

const noGate = <Context>(tool: Tool<unknown, Context>) => tool

async function conversationStore(file: ConversationFile | undefined) {
  const store = memoryConversationStore()
  for (const exchange of file?.exchanges ?? []) await store.append(file?.id ?? '', exchange)
  return store
}

async function conversationOf(
  store: Awaited<ReturnType<typeof conversationStore>>,
  id: string,
): Promise<ConversationFile> {
  return { id, exchanges: await store.load(id, { last: Number.MAX_SAFE_INTEGER }) }
}

/** A run's events and result, with the moment its result resolved in the log. */
async function drive(
  run: ReturnType<ReturnType<typeof agentOf>['run']>,
  events: AgentEvent[],
  log: string[],
): Promise<RunResult> {
  for await (const event of run) events.push(event)
  const result = await run.result
  log.push('result')
  return result
}

/** A JSON copy, so that a store's later writes never reach a value already read. */
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value))

/**
 * The writing process: a new durable run of `setup.write.input` through a save port over a
 * memory run store, which dies after its kill point (every later save answers `lost`).
 */
export async function writeRecord(setup: RunSetup, orders?: Orders) {
  const { write, lease } = setup
  const store = memoryRunStore()
  const conversations = await conversationStore(
    setup.conversation && { id: setup.conversation.id, exchanges: setup.conversation.history },
  )
  const leaseClock = fixedClock(write.lease.clock.start, write.lease.clock.step)
  const port = savePort(
    { store, leaseMs: lease.ms },
    leaseClock,
    { owner: write.lease.owner, version: 0 },
    [],
  )
  let killed = false
  const durable: SavePort = {
    journal: port.journal,
    async save(save) {
      if (killed) return { kind: 'lost' }
      const answer = await port.save(save)
      if (save.point === write.kill) killed = true
      return answer
    },
  }
  const controller = new AbortController()
  const executions: Execution[] = []
  const log: string[] = []
  const settled: Promise<void>[] = []
  const gate = orders ? gates(orders) : noGate
  const hooks = { executions, log, abort: () => controller.abort(), settled }
  const agent = agentOf(setup, write, stubTools(setup, write, gate, hooks))
  const events: AgentEvent[] = []
  const run = agent.run(write.input, {
    signal: controller.signal,
    durable,
    ...(setup.conversation && {
      conversation: { store: conversations, id: setup.conversation.id },
    }),
  })
  const result = await drive(run, events, log)
  await Promise.all(settled)
  // Any save the late outcome could still cause has had its turn.
  await new Promise<void>((done) => setImmediate(done))
  const started = events.find((event) => event.type === 'run.started')
  if (started?.type !== 'run.started') throw new Error('the writing run did not start')
  const record = await store.load(started.runId)
  if (record === undefined) throw new Error(`the store holds no record of ${started.runId}`)
  return {
    record: copy(record),
    ...(setup.conversation && {
      conversation: await conversationOf(conversations, setup.conversation.id),
    }),
    events,
    result,
    executions,
    log,
  }
}

/** The answers of one round, from tool call ids to the requests of `record`'s state. */
function approvalsFor(
  record: RunRecord,
  answers: { readonly [callId: string]: ApprovalAnswer },
): Approvals {
  const approvals: { [requestId: string]: ApprovalAnswer } = {}
  for (const request of record.state.approvals) {
    const answer = request.call && answers[request.call.callId]
    if (answer) approvals[request.requestId] = answer
  }
  return approvals
}

/**
 * The resumed process: loads `record` (and `conversation`) into fresh stores and, for each round
 * of answers, acquires the lease and resumes the record's state under it, until a round does not
 * end interrupted or the store refuses the lease. Returns the canonical lines of every round's
 * events and the last result, and the stores' content afterwards.
 */
export async function resumeRecord(
  setup: RunSetup,
  record: RunRecord,
  conversation?: ConversationFile,
  orders?: Orders,
) {
  const { resume, lease } = setup
  const store: RunStore = memoryRunStore()
  await store.create(copy(record))
  const conversations = await conversationStore(conversation)
  const leaseClock = fixedClock(resume.lease.clock.start, resume.lease.clock.step)
  const executions: Execution[] = []
  const log: string[] = []
  const gate = orders ? gates(orders) : noGate
  const hooks = { executions, log, abort: () => {}, settled: [] }
  const agent = agentOf(setup, resume, stubTools(setup, resume, gate, hooks))
  const events: AgentEvent[] = []
  let result: RunResult | undefined
  for (const answers of resume.answers) {
    const current = await store.load(record.runId)
    if (current === undefined) break
    const now = leaseClock.now()
    const owner = resume.lease.owner
    const acquired = await store.acquire(
      record.runId,
      current.version,
      { owner, expiresAt: now + lease.ms },
      now,
    )
    if (acquired.kind !== 'ok') break
    const held = acquired.record
    const durable = savePort(
      { store, leaseMs: lease.ms },
      leaseClock,
      { owner, version: held.version },
      held.journal,
      record.runId,
    )
    const run = agent.run(undefined, {
      resume: held.state,
      approvals: approvalsFor(held, answers),
      durable,
      ...(conversation && { conversation: { store: conversations } }),
    })
    result = await drive(run, events, log)
    if (result.stopReason !== 'interrupted') break
  }
  const final = await store.load(record.runId)
  if (final === undefined) throw new Error(`the store lost the record of ${record.runId}`)
  const lines = result === undefined ? [] : [...events, { result }].map(canonicalize)
  return {
    lines,
    record: copy(final),
    ...(conversation && { conversation: await conversationOf(conversations, conversation.id) }),
    executions,
  }
}

const nameOf = (scenario: RunScenario) => `${scenario.source}#${scenario.case}`

/** How many calls of a case can wait at a gate at once. */
function parallelOf(setup: RunSetup): number {
  const turns = [...setup.write.turns, ...setup.resume.turns]
  return Math.max(
    1,
    ...turns.map((turn) => turn.filter((part) => part.type === 'tool-call').length),
  )
}

/** The files of one case's folder, by name, as one order pair gives them. */
async function filesOf(scenario: RunScenario, pin: string, orders: Orders) {
  const { setup } = scenario
  const written = await writeRecord(setup, orders)
  const resumed = await resumeRecord(setup, written.record, written.conversation, orders)
  const text = (value: unknown) => `${canonicalize(value)}\n`
  const header = {
    fixture: 'run',
    version: 1,
    pin,
    source: scenario.source,
    title: scenario.title,
    order: 'exact',
    ...setup,
  }
  const files = new Map<string, string>([
    ['resume.json', text(header)],
    ['record.json', text(written.record)],
    ['expected.jsonl', resumed.lines.map((line) => `${line}\n`).join('')],
    ['final-record.json', text(resumed.record)],
  ])
  if (written.conversation) files.set('conversation.json', text(written.conversation))
  if (resumed.conversation) files.set('final-conversation.json', text(resumed.conversation))
  return files
}

/**
 * The files of one case's folder. The case runs, both processes, under every order pair of its
 * calls' check and execution phases; it fails unless every pair gives the same files, naming the
 * phases whose order changes them.
 */
export async function generateRunFixture(
  scenario: RunScenario,
  pin: string,
): Promise<Map<string, string>> {
  const pairs = orderPairs(parallelOf(scenario.setup))
  const runs: { orders: Orders; text: string; files: Map<string, string> }[] = []
  for (const orders of pairs) {
    const files = await filesOf(scenario, pin, orders)
    runs.push({ orders, files, text: [...files].map((entry) => entry.join('\n')).join('\n') })
  }
  const [baseline] = runs
  if (baseline === undefined) throw new Error(`${nameOf(scenario)}: no order pair`)
  const differing = runs.filter((run) => run.text !== baseline.text)
  if (differing.length > 0) {
    const phases: string[] = []
    if (differing.some((run) => samePhase(run.orders, baseline.orders, 'execution'))) {
      phases.push('check')
    }
    if (differing.some((run) => samePhase(run.orders, baseline.orders, 'check'))) {
      phases.push('execution')
    }
    if (phases.length === 0) phases.push('check and execution')
    throw new Error(
      `${nameOf(scenario)}: a run fixture must be exact, but its files depend on the order in which the calls complete their ${phases.join(' and ')} phase`,
    )
  }
  return baseline.files
}

/**
 * Every run fixture, by path relative to the repository root. Each `resume.json` must follow
 * `schema` (`conformance/schema/runs.schema.json`), or the generator fails naming the case.
 */
export async function runFixtures(
  scenarios: readonly RunScenario[],
  pin: string,
  schema: { readonly [keyword: string]: unknown },
): Promise<Map<string, string>> {
  const files = new Map<string, string>()
  for (const scenario of scenarios) {
    const folder = `conformance/fixtures/runs/${scenario.case}`
    if (files.has(`${folder}/resume.json`)) throw new Error(`${folder}: two cases write it`)
    const generated = await generateRunFixture(scenario, pin)
    const problems = checkSchema(schema, JSON.parse(generated.get('resume.json') ?? 'null'))
    if (problems.length > 0) throw new Error(`${folder}/resume.json: ${problems.join('; ')}`)
    for (const [name, text] of generated) files.set(`${folder}/${name}`, text)
  }
  return files
}

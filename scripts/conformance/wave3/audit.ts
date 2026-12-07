// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The audit fixtures `governance/audit/<name>.json` (ADR 0021, section 3; FR-PRT4, FR-PRT11):
// the JSON lines an audit sink receives, `JSON.stringify(entry)` with the reference's field
// order, along steps of the audited agent, the audited desk and the audited stores.
//
// `setup.agent` is an agent in the vocabulary of `runs.ts`, whose model is the scripted port
// `setup.model.id` with each step's `turns`. `setup.audit` gives the one `AuditOptions` every
// wrapper shares: `fixedClock(start, step)` (read once per entry), `actor` and `tenant` (null:
// absent) and `content`. `setup.desk` (or null): a non-durable desk, `createApprovals` over
// `memoryApprovalStore({ clock })`, both on `fixedClock(start, step)`, wrapped by
// `auditedDesk`. `setup.stores` (or null): `memoryRunStore`, `memoryApprovalStore` and
// `memoryConversationStore`, each on one clock that reads each seed's `at` while it is written,
// and wrapped by `audited`; `seeds` are written in order through the audited stores (their
// writes give no entry): a run record (`create`), an approval store's run state (`saveRun`) or a
// conversation exchange (`append`), under `tenant` (null: no scope).
//
// Each step does one thing; `lines` are the entries it gave, in order:
// - `run`: the audited agent runs `input` with `turns` and ids `<prefix>1`, …, its events read
//   to the end; `resume`: the same, resumed from the last ready `resumeOptions`, with its
//   `resume` and `approvals`;
// - `record`: the desk records the interrupts of the last run or resume with `options`;
// - `answer`, `resumeOptions`: the desk's methods with the step's arguments;
// - `delete`, `prune`: an audited store's methods under `tenant` (null: no scope).
// `outcome` is what the step returned, in canonical JSON: a run's stop reason, the readiness
// (`ready`, or the refusal's `pending` count or `reason`), the desk's result kinds, a store's
// result.
//
// Caller JSON in a setup (tool schemas, inputs and outputs, edited inputs, seeded records) has
// sorted keys, but in the scenario marked `d9` (D-9), whose lines are still the reference's:
// an entry holds no caller JSON.
import type {
  AgentEvent,
  Approvals,
  ConversationExchange,
  JsonValue,
  ModelStreamPart,
  RunRecord,
  SerializedRunState,
} from '@lugos/core'
import { type AuditOptions, audited, auditedAgent, auditedDesk } from '@lugos/governance'
import {
  type AnswerInput,
  createApprovals,
  memoryApprovalStore,
  memoryRunStore,
  type RecordOptions,
} from '@lugos/hitl'
import { fixedClock, memoryConversationStore } from '@lugos/testing'
import { canonicalize } from '../canonical.ts'
import { scripted } from '../events.ts'
import { type AgentSetup, agentOf, type StubTool, textReply, toolReply } from './runs.ts'

type Turns = readonly (readonly ModelStreamPart[])[]
type Clocked = { readonly start: number; readonly step: number }
type StoreKind = 'run' | 'approval' | 'conversation'

type Seed =
  | { readonly at: number; readonly tenant: string | null; readonly run: RunRecord }
  | {
      readonly at: number
      readonly tenant: string | null
      readonly saveRun: { readonly runId: string; readonly state: SerializedRunState }
    }
  | {
      readonly at: number
      readonly tenant: string | null
      readonly append: {
        readonly conversationId: string
        readonly exchange: ConversationExchange
      }
    }

export type AuditStep =
  | {
      readonly op: 'run'
      readonly input: string
      readonly turns: Turns
      readonly ids: { readonly prefix: string }
    }
  | { readonly op: 'resume'; readonly turns: Turns; readonly ids: { readonly prefix: string } }
  | { readonly op: 'record'; readonly options: RecordOptions }
  | { readonly op: 'answer'; readonly requestId: string; readonly input: AnswerInput }
  | { readonly op: 'resumeOptions'; readonly runId: string }
  | {
      readonly op: 'delete'
      readonly store: StoreKind
      readonly id: string
      readonly tenant: string | null
    }
  | {
      readonly op: 'prune'
      readonly store: StoreKind
      readonly before: number
      readonly tenant: string | null
    }

export type AuditSetup = {
  readonly agent: AgentSetup
  readonly model: { readonly id: string }
  readonly audit: {
    readonly clock: Clocked
    readonly actor: string | null
    readonly tenant: string | null
    readonly content: 'none' | 'entry'
  }
  readonly desk: { readonly clock: Clocked } | null
  readonly stores: { readonly seeds: readonly Seed[] } | null
}

type Scenario = {
  readonly file: string
  readonly source: string
  readonly title: string
  readonly d9: boolean
  readonly setup: AuditSetup
  readonly steps: readonly AuditStep[]
}

const AUDIT = 'packages/governance/test/acceptance/audit.test.ts'
const STORES = 'packages/governance/test/acceptance/stores.test.ts'
const AGENT_TITLE =
  "FR-GOV13: given an audited agent with a write tool needing approval and a beforeTool hook denying a second tool, resumed twice through an inner agent that records its first pull, and a second agent whose model fails, when they run, then each auditable event gives one entry in event order, a resume's run.started and approval.applied come before the first pull, and the failed run ends with run.ended error and the error's code"
const DESK_TITLE =
  'FR-GOV14: given an audited durable desk, requests p and q recorded by u0, e past its expiry and an elicitation recorded by u1, when they are answered, refused, resumed and released, then the sink receives approval.requested, approval.answered for every answer refused or not, resume.refused, run.claimed and run.released in call order, and the desk returns what the unwrapped desk returns'
const STORES_TITLE =
  'FR-GOV12: given audited stores of each kind under a view of tenant A, with a recording sink and then a rejecting one, when delete, prune and every other method are called, then the sink receives store.deleted ok then missing and store.pruned with its count and before, nothing else, each method returns what the store returns, and a rejecting sink makes delete reject with audit_failed after the deletion'

const DAY = 86_400_000

/** A tool that needs approval, whose calls return `done`. */
const send = (schema: { readonly [key: string]: JsonValue }): StubTool => ({
  name: 'send',
  description: 'Sends a message.',
  inputSchema: schema,
  effect: 'write',
  needsApproval: true,
  calls: { 'call-1': { value: 'sent' } },
})

const deskAgent = (schema: { readonly [key: string]: JsonValue }): AgentSetup => ({
  name: 'assistant',
  budget: { maxSteps: 4 },
  tools: [send(schema)],
  clock: { start: 1_000, step: 1 },
})
const SORTED_SCHEMA = {
  properties: { body: { type: 'string' }, to: { type: 'string' } },
  type: 'object',
}

const state = (runId: string): SerializedRunState => ({
  version: 1,
  runId,
  agent: 'assistant',
  messages: [{ role: 'user', content: [{ type: 'text', text: 'Hello.' }] }],
  step: 1,
  usage: { inputTokens: 1, outputTokens: 0 },
  pendingToolCalls: [],
  toolResults: [],
  approvals: [],
})
const ended = (runId: string): RunRecord => ({
  runId,
  state: state(runId),
  status: 'ended',
  end: { stopReason: 'end', output: 'Done.' },
  version: 1,
  journal: [],
})

const SCENARIOS: readonly Scenario[] = [
  {
    file: 'scripted-run',
    source: AUDIT,
    title: AGENT_TITLE,
    d9: false,
    setup: {
      agent: {
        name: 'assistant',
        budget: { maxSteps: 4 },
        tools: [
          {
            name: 'lookup',
            description: 'Looks a word up.',
            inputSchema: { properties: { word: { type: 'string' } }, type: 'object' },
            effect: 'read',
            calls: { 'call-1': { value: { definition: 'A greeting.', word: 'hello' } } },
          },
          {
            name: 'wipe',
            description: 'Wipes the notes.',
            inputSchema: { type: 'object' },
            effect: 'write',
            calls: {},
          },
        ],
        decisions: [
          {
            hook: 'beforeTool',
            toolName: 'wipe',
            decision: { kind: 'deny', reason: 'Wiping is not allowed.' },
          },
        ],
        clock: { start: 1_000, step: 1 },
      },
      model: { id: 'scripted:audit' },
      audit: {
        clock: { start: 5_000, step: 10 },
        actor: 'ops',
        tenant: 'acme',
        content: 'entry',
      },
      desk: null,
      stores: null,
    },
    steps: [
      {
        op: 'run',
        input: 'Look up hello, then wipe the notes.',
        turns: [
          toolReply('call-1', 'lookup', { word: 'hello' }),
          toolReply('call-2', 'wipe', {}),
          textReply('I could not wipe the notes.'),
        ],
        ids: { prefix: 'run-' },
      },
      {
        op: 'run',
        input: 'Try again.',
        turns: [
          [
            {
              type: 'error',
              error: { name: 'LugosError', message: 'Slow down.', code: 'rate_limited' },
            },
          ],
        ],
        ids: { prefix: 'failed-' },
      },
    ],
  },
  {
    file: 'desk-resume',
    source: AUDIT,
    title: DESK_TITLE,
    d9: false,
    setup: {
      agent: deskAgent(SORTED_SCHEMA),
      model: { id: 'scripted:desk' },
      audit: { clock: { start: 5_000, step: 10 }, actor: 'ops', tenant: 'acme', content: 'none' },
      desk: { clock: { start: 2_000, step: 0 } },
      stores: null,
    },
    steps: [
      {
        op: 'run',
        input: 'Send hello to Bob.',
        turns: [toolReply('call-1', 'send', { body: 'hello', to: 'bob@example.org' })],
        ids: { prefix: 'run-' },
      },
      { op: 'record', options: { assignees: ['ana'], ttlMs: DAY, asker: 'u0' } },
      {
        op: 'answer',
        requestId: 'run-3',
        input: {
          actor: 'ana',
          answer: 'approved',
          input: { body: 'hello', to: 'robert@example.org' },
        },
      },
      { op: 'resumeOptions', runId: 'run-1' },
      { op: 'resume', turns: [textReply('Sent.')], ids: { prefix: 'resumed-' } },
    ],
  },
  {
    file: 'refused-resume',
    source: AUDIT,
    title: DESK_TITLE,
    d9: false,
    setup: {
      agent: deskAgent(SORTED_SCHEMA),
      model: { id: 'scripted:refused' },
      audit: { clock: { start: 5_000, step: 10 }, actor: null, tenant: null, content: 'entry' },
      desk: { clock: { start: 2_000, step: 0 } },
      stores: null,
    },
    steps: [
      {
        op: 'run',
        input: 'Send hello to Bob.',
        turns: [toolReply('call-1', 'send', { body: 'hello', to: 'bob@example.org' })],
        ids: { prefix: 'run-' },
      },
      { op: 'record', options: { assignees: ['ana'], ttlMs: DAY, asker: 'u0' } },
      { op: 'resumeOptions', runId: 'run-1' },
      { op: 'resumeOptions', runId: 'run-404' },
      { op: 'answer', requestId: 'run-404', input: { actor: 'ana', answer: 'approved' } },
      {
        op: 'answer',
        requestId: 'run-3',
        input: { actor: 'ana', answer: 'denied', reason: 'Bob is on leave.' },
      },
      { op: 'answer', requestId: 'run-3', input: { actor: 'ana', answer: 'approved' } },
      { op: 'resumeOptions', runId: 'run-1' },
      { op: 'resume', turns: [textReply('Not sent.')], ids: { prefix: 'resumed-' } },
    ],
  },
  {
    file: 'deletion',
    source: STORES,
    title: STORES_TITLE,
    d9: false,
    setup: {
      agent: deskAgent(SORTED_SCHEMA),
      model: { id: 'scripted:unused' },
      audit: { clock: { start: 5_000, step: 10 }, actor: 'ops', tenant: 'acme', content: 'none' },
      desk: null,
      stores: {
        seeds: [
          { at: 100, tenant: 'acme', run: ended('run-1') },
          { at: 100, tenant: null, run: ended('run-2') },
          { at: 100, tenant: 'acme', saveRun: { runId: 'run-1', state: state('run-1') } },
          {
            at: 100,
            tenant: 'acme',
            append: {
              conversationId: 'conv-1',
              exchange: { runId: 'run-1', input: 'Hello.', output: 'Hi.' },
            },
          },
        ],
      },
    },
    steps: [
      { op: 'delete', store: 'run', id: 'run-1', tenant: 'acme' },
      { op: 'delete', store: 'run', id: 'run-1', tenant: 'acme' },
      { op: 'delete', store: 'run', id: 'run-2', tenant: null },
      { op: 'delete', store: 'approval', id: 'run-1', tenant: 'acme' },
      { op: 'delete', store: 'conversation', id: 'conv-1', tenant: 'acme' },
      { op: 'delete', store: 'conversation', id: 'conv-1', tenant: 'globex' },
    ],
  },
  {
    file: 'prune',
    source: STORES,
    title: STORES_TITLE,
    d9: false,
    setup: {
      agent: deskAgent(SORTED_SCHEMA),
      model: { id: 'scripted:unused' },
      audit: { clock: { start: 5_000, step: 10 }, actor: 'ops', tenant: 'acme', content: 'none' },
      desk: null,
      stores: {
        seeds: [
          { at: 100, tenant: 'acme', run: ended('run-1') },
          { at: 150, tenant: 'acme', run: ended('run-2') },
          { at: 300, tenant: 'acme', run: ended('run-3') },
          { at: 100, tenant: null, run: ended('run-4') },
          { at: 100, tenant: 'acme', saveRun: { runId: 'run-1', state: state('run-1') } },
          {
            at: 100,
            tenant: null,
            append: {
              conversationId: 'conv-1',
              exchange: { runId: 'run-4', input: 'Hello.', output: 'Hi.' },
            },
          },
        ],
      },
    },
    steps: [
      { op: 'prune', store: 'run', before: 200, tenant: 'acme' },
      { op: 'prune', store: 'run', before: 200, tenant: 'acme' },
      { op: 'prune', store: 'approval', before: 200, tenant: 'acme' },
      { op: 'prune', store: 'conversation', before: 200, tenant: null },
    ],
  },
  {
    file: 'unsorted',
    source: AUDIT,
    title: DESK_TITLE,
    d9: true,
    setup: {
      agent: deskAgent({ type: 'object', properties: { to: { type: 'string' } } }),
      model: { id: 'scripted:unsorted' },
      audit: { clock: { start: 5_000, step: 10 }, actor: 'ops', tenant: 'acme', content: 'entry' },
      desk: { clock: { start: 2_000, step: 0 } },
      stores: null,
    },
    steps: [
      {
        op: 'run',
        input: 'Send hello to Bob.',
        turns: [toolReply('call-1', 'send', { to: 'bob@example.org', body: 'hello' })],
        ids: { prefix: 'run-' },
      },
      { op: 'record', options: { assignees: ['ana'], ttlMs: DAY, asker: 'u0' } },
      {
        op: 'answer',
        requestId: 'run-3',
        input: {
          actor: 'ana',
          answer: 'approved',
          input: { to: 'robert@example.org', body: 'hello' },
        },
      },
      { op: 'resumeOptions', runId: 'run-1' },
      { op: 'resume', turns: [textReply('Sent.')], ids: { prefix: 'resumed-' } },
    ],
  },
]

/** A clock that reads `time` until it is set again. */
function movable(start: number) {
  let time = start
  return {
    now: () => time,
    set(next: number) {
      time = next
    },
  }
}

const scopeOf = (tenant: string | null) => (tenant === null ? undefined : { tenant })

/** Runs `scenario`, collecting each step's lines. */
async function play(scenario: Scenario) {
  const { setup } = scenario
  let lines: string[] = []
  const options: AuditOptions = {
    sink: (entry) => {
      lines.push(JSON.stringify(entry))
    },
    clock: fixedClock(setup.audit.clock.start, setup.audit.clock.step),
    ...(setup.audit.actor !== null && { actor: setup.audit.actor }),
    ...(setup.audit.tenant !== null && { tenant: setup.audit.tenant }),
    content: setup.audit.content,
  }
  const deskClock = setup.desk && fixedClock(setup.desk.clock.start, setup.desk.clock.step)
  const desk =
    deskClock &&
    auditedDesk(
      createApprovals({ store: memoryApprovalStore({ clock: deskClock }), clock: deskClock }),
      options,
    )
  const storeClock = movable(0)
  const stores = {
    run: audited(memoryRunStore({ clock: storeClock }), options),
    approval: audited(memoryApprovalStore({ clock: storeClock }), options),
    conversation: audited(memoryConversationStore({ clock: storeClock }), options),
  }
  for (const seed of setup.stores?.seeds ?? []) {
    storeClock.set(seed.at)
    const scope = scopeOf(seed.tenant)
    if ('run' in seed) await stores.run.create(seed.run, scope)
    else if ('saveRun' in seed) {
      await stores.approval.saveRun(seed.saveRun.runId, seed.saveRun.state, scope)
    } else {
      await stores.conversation.append(seed.append.conversationId, seed.append.exchange, scope)
    }
  }
  if (lines.length > 0) throw new Error(`${scenario.file}: a seed gave an entry`)

  let events: AgentEvent[] = []
  let ready: { resume: SerializedRunState; approvals: Approvals } | undefined
  const deskOf = () => {
    if (desk === null) throw new Error(`${scenario.file}: no desk`)
    return desk
  }
  const steps = []
  for (const step of scenario.steps) {
    lines = []
    let outcome: unknown
    if (step.op === 'run' || step.op === 'resume') {
      const model = scripted(setup.model.id, step.turns)
      const agent = auditedAgent(agentOf(setup.agent, model, step.ids.prefix), options)
      const resumed = ready
      if (step.op === 'resume' && resumed === undefined) throw new Error('no ready resume')
      const handle =
        step.op === 'run' || resumed === undefined
          ? agent.run(step.op === 'run' ? step.input : '')
          : agent.run(undefined, { resume: resumed.resume, approvals: resumed.approvals })
      events = []
      for await (const event of handle) events.push(event)
      const last = events.at(-1)
      outcome =
        last?.type === 'run.finished'
          ? { stopReason: last.stopReason }
          : { error: last?.type === 'run.error' ? (last.error.code ?? null) : null }
    } else if (step.op === 'record') {
      const writes = await deskOf().record(events, step.options)
      outcome = writes.map((write) => write.kind)
    } else if (step.op === 'answer') {
      outcome = { kind: (await deskOf().answer(step.requestId, step.input)).kind }
    } else if (step.op === 'resumeOptions') {
      const readiness = await deskOf().resumeOptions(step.runId)
      if (readiness.ready) {
        ready = { resume: readiness.resume, approvals: readiness.approvals }
        outcome = { ready: true }
      } else {
        outcome =
          'pending' in readiness
            ? { pending: readiness.pending.length, ready: false }
            : { ready: false, reason: readiness.reason }
      }
    } else if (step.op === 'delete') {
      outcome = await stores[step.store].delete(step.id, scopeOf(step.tenant))
    } else {
      outcome = await stores[step.store].prune({ before: step.before }, scopeOf(step.tenant))
    }
    if (lines.length === 0) throw new Error(`${scenario.file}: step ${step.op} gave no entry`)
    steps.push({ do: step, outcome: canonicalize(outcome), lines })
  }
  return steps
}

/** Every audit fixture file, by name. */
export async function auditFiles(pin: string): Promise<Map<string, unknown>> {
  const files = new Map<string, unknown>()
  for (const scenario of SCENARIOS) {
    const { file, source, title, d9, setup } = scenario
    const steps = await play(scenario)
    files.set(`${file}.json`, {
      fixture: 'audit',
      version: 1,
      pin,
      source,
      title,
      d9,
      setup,
      steps,
    })
  }
  return files
}

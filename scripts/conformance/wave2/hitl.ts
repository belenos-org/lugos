// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The hitl fixtures (ADR 0018, section 13; FR-LANG30): the memory approval store's JSON form and
// its approval records along the steps of a desk, so that a desk answered in one language resumes
// in another. Each step starts from the store JSON of the step before (an empty store,
// `{"records":[],"runs":[]}`, for the first), read with `memoryApprovalStore.fromJSON`, as a new
// process would; the clock reads the step's `now`; `call` names the method and its arguments;
// `outcome` is what it returned (`null` for nothing) and `store` the store's `toJSON()` after it.
// `target: "desk"` calls `createApprovals({ store, clock })`, `target: "store"` the methods of a
// managed store, `memoryApprovalStore({ clock })`. `hitl/run-status.json` holds `RunStatus` with the MCP
// and A2A statuses `runStatus`, `mcpTaskStatus` and `a2aTaskState` give for run records.
import {
  type AgentEvent,
  type ApprovalRecord,
  type ApprovalUpdate,
  defineAgent,
  type ModelStreamPart,
  type RunRecord,
  type SerializedRunState,
  type Tool,
} from '@lugos/core'
import {
  type AnswerInput,
  type ApprovalDesk,
  a2aTaskState,
  askTool,
  createApprovals,
  type ListQueryShape,
  type ManagedApprovalStoreShape,
  mcpTaskStatus,
  memoryApprovalStore,
  type RecordOptions,
  runStatus,
  type ScopeShape,
} from '@lugos/hitl'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { canonicalize } from '../canonical.ts'
import type { WireCase, WireFile } from '../wire.ts'

const usage = (path: string) => `packages/hitl/test/usage/${path}.test.ts`

type Step = {
  readonly now: number
  readonly call: string
  readonly outcome: string
  readonly store: string
}
/** A desk method and its arguments, as `call` holds them. */
type DeskCall =
  | {
      readonly method: 'record'
      readonly events: readonly AgentEvent[]
      readonly options: RecordOptions
    }
  | { readonly method: 'answer'; readonly requestId: string; readonly input: AnswerInput }
  | { readonly method: 'get'; readonly requestId: string }
  | { readonly method: 'queue'; readonly query: { readonly assignee: string } }
  | {
      readonly method: 'resumeOptions'
      readonly runId: string
      readonly options?: { readonly agent?: string }
    }
  | { readonly method: 'release'; readonly runId: string; readonly version: number }
  | { readonly method: 'runAgent'; readonly runId: string }
/** A managed store method and its arguments. */
type StoreCall = (
  | { readonly method: 'saveRun'; readonly runId: string; readonly state: SerializedRunState }
  | { readonly method: 'put'; readonly record: ApprovalRecord }
  | {
      readonly method: 'answer'
      readonly requestId: string
      readonly version: number
      readonly update: ApprovalUpdate
    }
  | { readonly method: 'claimRun'; readonly runId: string; readonly version: number }
  | { readonly method: 'pendingFor'; readonly query: { readonly assignee?: string } }
  | { readonly method: 'list'; readonly query: ListQueryShape }
) & { readonly scope?: ScopeShape }
export type HitlFixture = {
  readonly source: string
  readonly title: string
  readonly target: 'desk' | 'store'
  readonly steps: readonly Step[]
}

const EMPTY = { runs: [], records: [] }
const DAY = 86_400_000

async function eventsOf(run: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of run) events.push(event)
  return events
}

/** A stub tool that waits for a human before it runs. */
const approved = (name: string, effect: 'write' | 'external'): Tool => ({
  name,
  description: `The ${name} tool.`,
  inputSchema: { type: 'object' },
  effect,
  needsApproval: true,
  execute: () => `${name} done`,
})

/** The events of a run whose first step asks for `calls`; it pauses on those that need approval. */
function paused(
  name: string,
  tools: readonly Tool[],
  calls: readonly ModelStreamPart[],
  prefix: string,
) {
  const agent = defineAgent({
    name,
    model: fakeModel([[...calls, { type: 'finish', finishReason: { unified: 'tool-calls' } }]]),
    tools,
    budget: { maxSteps: 4 },
    clock: fixedClock(1_000, 1),
    ids: sequentialIds(prefix),
  })
  return eventsOf(agent.run('Go.'))
}

/** The request ids of the interrupts among `events`, in the order of `callIds`. */
const requestIds = (events: readonly AgentEvent[], callIds = ['call-1', 'call-2']) =>
  callIds.map((callId) => {
    for (const event of events) {
      if (event.type === 'interrupt' && event.request.call?.callId === callId) {
        return event.request.requestId
      }
    }
    return ''
  })

function deskCall(desk: ApprovalDesk, call: DeskCall): Promise<unknown> {
  switch (call.method) {
    case 'record':
      return desk.record(call.events, call.options)
    case 'answer':
      return desk.answer(call.requestId, call.input)
    case 'get':
      return desk.get(call.requestId)
    case 'queue':
      return desk.queue(call.query)
    case 'resumeOptions':
      return desk.resumeOptions(call.runId, call.options)
    case 'release':
      return desk.release(call.runId, call.version)
    case 'runAgent':
      return desk.runAgent(call.runId)
  }
}

function storeCall(store: ManagedApprovalStoreShape, call: StoreCall): Promise<unknown> {
  switch (call.method) {
    case 'saveRun':
      return store.saveRun(call.runId, call.state, call.scope)
    case 'put':
      return store.put(call.record, call.scope)
    case 'answer':
      return store.answer(call.requestId, call.version, call.update, call.scope)
    case 'claimRun':
      return store.claimRun(call.runId, call.version, call.scope)
    case 'pendingFor':
      return store.pendingFor(call.query, call.scope)
    case 'list':
      return store.list(call.query, call.scope)
  }
}

/** Runs `calls` on a desk, each from the JSON form of the store the step before left. */
async function deskSteps(
  calls: readonly (readonly [now: number, call: DeskCall])[],
): Promise<Step[]> {
  let json: unknown = EMPTY
  const steps: Step[] = []
  for (const [now, call] of calls) {
    const store = memoryApprovalStore.fromJSON(JSON.parse(canonicalize(json)))
    const desk = createApprovals({ store, clock: { now: () => now } })
    const outcome = await deskCall(desk, call)
    json = store.toJSON()
    steps.push({
      now,
      call: canonicalize(call),
      outcome: canonicalize(outcome ?? null),
      store: canonicalize(json),
    })
  }
  return steps
}

/** Runs `calls` on a managed memory store, each from the JSON form the step before left. */
async function storeSteps(
  calls: readonly (readonly [now: number, call: StoreCall])[],
): Promise<Step[]> {
  let json: unknown = EMPTY
  const steps: Step[] = []
  for (const [now, call] of calls) {
    const store = memoryApprovalStore.fromJSON(JSON.parse(canonicalize(json)), {
      clock: { now: () => now },
    })
    const outcome = await storeCall(store, call)
    json = store.toJSON()
    steps.push({
      now,
      call: canonicalize(call),
      outcome: canonicalize(outcome ?? null),
      store: canonicalize(json),
    })
  }
  return steps
}

/** The interrupted run of two calls, `save_note` (write) and `notify` (external). */
const twoCalls = () =>
  paused(
    'support',
    [approved('save_note', 'write'), approved('notify', 'external')],
    [
      { type: 'tool-call', callId: 'call-1', name: 'save_note', input: '{"text":"Refunded."}' },
      { type: 'tool-call', callId: 'call-2', name: 'notify', input: '{"text":"Done."}' },
    ],
    'sup-',
  )

/** The desk and store fixtures, by file name. */
export async function hitlFixtures(): Promise<Map<string, HitlFixture>> {
  const fixtures = new Map<string, HitlFixture>()

  const events = await twoCalls()
  const runId = events[0]?.type === 'run.started' ? events[0].runId : ''
  const [first = '', second = ''] = requestIds(events)
  const options = { assignees: ['ana', 'bob'], ttlMs: 60_000 }
  fixtures.set('approve-later.json', {
    source: usage('approve-a-tool-call-later'),
    title:
      'FR-H4: given a run interrupted for two tool calls, when one is answered, then both, then the resumed run asks again, then resumeOptions lists what is still pending, gives the resume options once (a concurrent resumeOptions gets claimed), and waits for the new request only',
    target: 'desk',
    steps: await deskSteps([
      [5_000, { method: 'record', events, options }],
      [5_500, { method: 'record', events, options }],
      [6_000, { method: 'queue', query: { assignee: 'ana' } }],
      [6_000, { method: 'answer', requestId: first, input: { answer: 'approved', actor: 'ana' } }],
      [6_100, { method: 'answer', requestId: first, input: { answer: 'approved', actor: 'ana' } }],
      [6_200, { method: 'answer', requestId: first, input: { answer: 'denied', actor: 'bob' } }],
      [6_300, { method: 'resumeOptions', runId }],
      [
        7_000,
        {
          method: 'answer',
          requestId: second,
          input: { answer: 'denied', actor: 'bob', reason: 'not now' },
        },
      ],
      [7_000, { method: 'get', requestId: second }],
      [7_100, { method: 'runAgent', runId }],
      [7_200, { method: 'resumeOptions', runId, options: { agent: 'support' } }],
      [7_300, { method: 'resumeOptions', runId }],
      [7_400, { method: 'release', runId, version: 1 }],
      [7_500, { method: 'resumeOptions', runId }],
      [7_600, { method: 'get', requestId: 'unknown' }],
    ]),
  })

  const late = await twoCalls()
  const [expiring = ''] = requestIds(late)
  fixtures.set('expire.json', {
    source: usage('let-unanswered-requests-expire'),
    title:
      'FR-H5: given a request whose expiresAt is reached, when it is read and the run resumes, then it reads as expired, resumes as denied with the reason expired, and the tool does not run',
    target: 'desk',
    steps: await deskSteps([
      [0, { method: 'record', events: late, options: { assignees: ['ana'], ttlMs: 1_000 } }],
      [999, { method: 'get', requestId: expiring }],
      [1_000, { method: 'get', requestId: expiring }],
      [1_000, { method: 'queue', query: { assignee: 'ana' } }],
      [
        1_500,
        { method: 'answer', requestId: expiring, input: { answer: 'approved', actor: 'ana' } },
      ],
      [
        1_500,
        { method: 'resumeOptions', runId: late[0]?.type === 'run.started' ? late[0].runId : '' },
      ],
    ]),
  })

  const question = {
    message: 'Which edition?',
    requestedSchema: {
      type: 'object',
      properties: { edition: { type: 'integer', minimum: 1 }, note: { type: 'string' } },
      required: ['edition'],
    },
  }
  const asked = await paused(
    'reviewer',
    [askTool(), approved('publish', 'external')],
    [
      { type: 'tool-call', callId: 'call-1', name: 'ask', input: JSON.stringify(question) },
      { type: 'tool-call', callId: 'call-2', name: 'publish', input: '{}' },
    ],
    'rev-',
  )
  const [ask = '', publish = ''] = requestIds(asked)
  const askOptions = { assignees: ['editor'], ttlMs: DAY, asker: 'alice' }
  fixtures.set('ask.json', {
    source: usage('ask-the-user-a-question'),
    title:
      'FR-ASK4: given a question for alice next to an approval, when it is recorded, answered and resumed, then it goes to alice alone (no asker throws), the answer is accepted, repeats or conflicts and reaches the model, bad or no content is invalid, a decline is denied, bob forbidden, refusals pending',
    target: 'desk',
    steps: await deskSteps([
      [10_000, { method: 'record', events: asked, options: askOptions }],
      [10_100, { method: 'queue', query: { assignee: 'alice' } }],
      [
        10_200,
        {
          method: 'answer',
          requestId: ask,
          input: { answer: 'approved', actor: 'bob', content: { edition: 2 } },
        },
      ],
      [
        10_300,
        {
          method: 'answer',
          requestId: ask,
          input: { answer: 'approved', actor: 'alice', content: { edition: 0 } },
        },
      ],
      [10_400, { method: 'answer', requestId: ask, input: { answer: 'approved', actor: 'alice' } }],
      [
        10_500,
        {
          method: 'answer',
          requestId: ask,
          input: { answer: 'approved', actor: 'alice', content: { edition: 2, note: 'second' } },
        },
      ],
      [
        10_600,
        {
          method: 'answer',
          requestId: publish,
          input: { answer: 'approved', actor: 'editor', content: { edition: 2 } },
        },
      ],
      [
        10_700,
        { method: 'answer', requestId: publish, input: { answer: 'approved', actor: 'editor' } },
      ],
      [
        10_800,
        { method: 'resumeOptions', runId: asked[0]?.type === 'run.started' ? asked[0].runId : '' },
      ],
    ]),
  })

  const interrupt = events.find((event) => event.type === 'interrupt')
  if (interrupt?.type !== 'interrupt') throw new Error('hitl: the run did not pause')
  const { state } = interrupt
  const [write] = await createApprovals({
    store: memoryApprovalStore(),
    clock: { now: () => 5_000 },
  }).record(events, options)
  if (write === undefined) throw new Error('hitl: nothing was recorded')
  const { record } = write
  fixtures.set('managed-store.json', {
    source: 'packages/hitl/test/acceptance/managed-stores.test.ts',
    title:
      'FR-GOV7: given the memory stores with and without a clock, a JSON form written at badfabc and a store holding two tenants, when the existing contracts run, the fixture loads and the two-tenant store goes through JSON, then every existing case passes, the fixture loads as unscoped records with no labels and updatedAt 0, and the reloaded store keeps each tenant apart',
    target: 'store',
    steps: await storeSteps([
      [
        100,
        { method: 'saveRun', runId, state, scope: { tenant: 'acme', labels: { subject: 'u1' } } },
      ],
      [200, { method: 'put', record, scope: { tenant: 'acme', labels: { subject: 'u1' } } }],
      [300, { method: 'put', record, scope: { tenant: 'globex' } }],
      [400, { method: 'put', record, scope: { tenant: 'acme' } }],
      [
        500,
        {
          method: 'answer',
          requestId: record.requestId,
          version: 0,
          update: { status: 'approved', answeredBy: 'ana', answeredAt: 500 },
          scope: { tenant: 'acme' },
        },
      ],
      [600, { method: 'claimRun', runId, version: 1, scope: { tenant: 'acme' } }],
      [700, { method: 'pendingFor', query: { assignee: 'ana' }, scope: { tenant: 'globex' } }],
      [800, { method: 'list', query: { limit: 10 }, scope: { tenant: 'acme' } }],
    ]),
  })
  return fixtures
}

/** `hitl/run-status.json`: a run record read at a time, its `RunStatus`, MCP and A2A statuses. */
export async function hitlWire(): Promise<WireFile> {
  const events = await twoCalls()
  const interrupt = events.find((event) => event.type === 'interrupt')
  if (interrupt?.type !== 'interrupt') throw new Error('hitl: the run did not pause')
  const base: RunRecord = {
    runId: interrupt.state.runId,
    state: interrupt.state,
    status: 'running',
    version: 1,
    journal: [],
  }
  const lease = { owner: 'worker-1', expiresAt: 2_000 }
  const records: [string, RunRecord, number][] = [
    ['running with a live lease', { ...base, lease }, 1_999],
    ['running with an expired lease', { ...base, lease }, 2_000],
    ['running without a lease', base, 0],
    ['interrupted', { ...base, status: 'interrupted' }, 0],
    ['ended interrupted', { ...base, status: 'ended', end: { stopReason: 'interrupted' } }, 0],
    [
      'RunStatus[finished].output: present',
      { ...base, status: 'ended', end: { stopReason: 'end', output: { id: 'A-1' } } },
      0,
    ],
    [
      'RunStatus[finished].output: null',
      { ...base, status: 'ended', end: { stopReason: 'end', output: null } },
      0,
    ],
    [
      'RunStatus[finished].output: absent',
      { ...base, status: 'ended', end: { stopReason: 'end' } },
      0,
    ],
    ['finished max_steps', { ...base, status: 'ended', end: { stopReason: 'max_steps' } }, 0],
    ['finished aborted', { ...base, status: 'ended', end: { stopReason: 'aborted' } }, 0],
    [
      'failed',
      {
        ...base,
        status: 'ended',
        end: { error: { name: 'LugosError', message: 'model failed', code: 'model_failed' } },
      },
      0,
    ],
    ['failed, ended without its end', { ...base, status: 'ended' }, 0],
  ]
  const cases: WireCase[] = records.map(([name, record, now]) => {
    const status = runStatus(record, now)
    return {
      name,
      json: canonicalize({
        record,
        now,
        status,
        mcp: mcpTaskStatus(status),
        a2a: a2aTaskState(status),
      }),
    }
  })
  return {
    source:
      'api/hitl.d.ts RunStatus: each case { record, now, status, mcp, a2a } holds a RunRecord read at now, and the RunStatus, McpTaskStatus and A2aTaskState of runStatus, mcpTaskStatus and a2aTaskState',
    cases,
  }
}

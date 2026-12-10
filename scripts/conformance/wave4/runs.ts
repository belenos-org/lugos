// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The cross-language resume fixtures (ADR 0024, section 7; FR-PRO17): runs the reference
// interrupted, for another language to resume, under `conformance/fixtures/<protocol>/runs/<case>/`.
// - MCP `input-required` and A2A `input-required`: a durable run on the `@lugos/hitl` desk, whose
//   remote tool asks once; the first process runs it to its interrupt, records the request and a
//   person approves it. A second process, which loads `record.json` into a fresh run store and
//   `approvals.json` into a fresh approval store, resumes it through `resumeOptions`. The files:
//   `setup.json` (agent, clock, ids, lease, the connection and the answer), `record.json` (the run
//   record, canonical JSON), `approvals.json` (the approval store's JSON form), `outgoing.json`
//   (the second process's exchanges with the server: what it sends, and the answers to replay),
//   `expected.jsonl` (the resumed run's events, canonical, one per line), `final-record.json`, and
//   `tampered.json` (the same record with a carry lugos did not write: its events and exchanges).
// - AG-UI `approval`: a run of the router (the reference's Elysia plugin) interrupted for
//   approval; `approvals.json` is the approval store after the interrupt, `request.json` the
//   resuming request, `expected.json` the response (status, content type, frames) and the store
//   after it; `refused.json` a resume by an actor `canAnswer` refuses, with the reference's status
//   and body and the store unchanged.

import { connectA2a } from '@lugos/a2a'
import {
  type AgentEvent,
  type Clock,
  defineAgent,
  type JsonValue,
  type ModelStreamPart,
  type RunRecord,
  type Tool,
} from '@lugos/core'
import { type LugosApprovals, lugos } from '@lugos/elysia'
import {
  createApprovals,
  type MemoryApprovalStore,
  type MemoryApprovalStoreJSON,
  memoryApprovalStore,
  memoryRunStore,
} from '@lugos/hitl'
import { connectMcp } from '@lugos/mcp'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'
import { Elysia } from 'elysia'
import { tckExecutor } from '../../../typescript/packages/a2a/test/support/executor.ts'
import { testFetch } from '../../../typescript/packages/a2a/test/support/fetch.ts'
import {
  AGENT_URL,
  a2aServer,
  agentCard,
} from '../../../typescript/packages/a2a/test/support/server.ts'
import { newRunBody, resumeBody } from '../../../typescript/packages/elysia/test/support/client.ts'
import {
  approvalTool,
  type Ctx,
  DAY,
  FUTURE,
  movableClock,
  type Ran,
  resolved,
  textTurn,
  toolTurn,
} from '../../../typescript/packages/elysia/test/support/runs.ts'
import { canonicalize } from '../canonical.ts'
import { withSequentialUuids } from './a2a.ts'
import { type Exchange, type Fetch, recording } from './exchanges.ts'

const canonical = (value: unknown) => `${canonicalize(value)}\n`
const jsonl = (events: readonly AgentEvent[]) => events.map((event) => canonical(event)).join('')

/** The clock both processes read: fixed, so that leases and records never depend on time. */
const NOW = 1_000
const LEASE_MS = 60_000
const clock: Clock = { now: () => NOW }

type DurableCase = {
  readonly agent: string
  readonly tools: (
    process: 'first' | 'second',
  ) => Promise<{ tools: readonly Tool[]; close(): Promise<void> }>
  readonly script: { readonly first: ModelStreamPart[][]; readonly second: ModelStreamPart[][] }
  readonly content: JsonValue
  /** The exchanges of the second process, as its connection recorded them. */
  readonly exchanges: () => readonly Exchange[]
  /** The record of the first process with a carry lugos did not write. */
  readonly tamper: (record: RunRecord) => RunRecord
}

async function collect(run: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of run) events.push(event)
  return events
}

/** A desk over fresh stores holding `record` and the approval store's JSON form `approvals`. */
async function secondDesk(record: RunRecord, approvals: unknown) {
  const runs = memoryRunStore({ clock })
  await runs.create(record)
  const store = memoryApprovalStore.fromJSON(approvals as MemoryApprovalStoreJSON, { clock })
  const desk = createApprovals({
    store,
    clock,
    runs: { store: runs, ids: sequentialIds('lease-2-'), leaseMs: LEASE_MS },
  })
  return { runs, desk }
}

/** The files of one durable case, by name under its folder. */
async function durableFiles(spec: DurableCase, setup: JsonValue): Promise<Map<string, string>> {
  const runs = memoryRunStore({ clock })
  const store = memoryApprovalStore({ clock })
  const desk = createApprovals({
    store,
    clock,
    runs: { store: runs, ids: sequentialIds('lease-1-'), leaseMs: LEASE_MS },
  })
  const agentOf = (tools: readonly Tool[], process: string, script: ModelStreamPart[][]) =>
    defineAgent({
      name: spec.agent,
      model: fakeModel(script),
      tools,
      budget: { maxSteps: 4 },
      clock: fixedClock(0),
      ids: sequentialIds(`${process}-`),
    })
  // The first process: the run interrupts; the request is recorded and approved.
  const first = await spec.tools('first')
  const events = await collect(
    agentOf(first.tools, 'p1', spec.script.first).run('Go.', { durable: desk.durableRun() }),
  )
  await first.close()
  const asked = events.flatMap((event) => (event.type === 'interrupt' ? [event] : []))
  const runId = asked[0]?.state.runId
  const requestId = asked[0]?.request.requestId
  if (runId === undefined || requestId === undefined) throw new Error(`${spec.agent}: no interrupt`)
  await desk.record(asked, { assignees: [], ttlMs: DAY, asker: 'alice' })
  const answer = { actor: 'alice', answer: 'approved' as const, content: spec.content }
  const answered = await desk.answer(requestId, answer)
  if (answered.kind !== 'ok') throw new Error(`${spec.agent}: the answer was refused`)
  const record = await runs.load(runId)
  if (record === undefined) throw new Error(`${spec.agent}: no run record`)
  const approvals = JSON.parse(JSON.stringify(store.toJSON()))

  /** The second process: loads the record and the approvals, resumes, returns what it saw. */
  const resume = async (loaded: RunRecord) => {
    const second = await secondDesk(loaded, approvals)
    const ready = await second.desk.resumeOptions(runId)
    if (!ready.ready) throw new Error(`${spec.agent}: not ready: ${JSON.stringify(ready)}`)
    const connection = await spec.tools('second')
    const resumed = await collect(
      agentOf(connection.tools, 'p2', spec.script.second).run(undefined, {
        resume: ready.resume,
        approvals: ready.approvals,
        durable: ready.durable,
      }),
    )
    await connection.close()
    return { events: resumed, final: await second.runs.load(runId), exchanges: spec.exchanges() }
  }
  const resumed = await resume(record)
  const tampered = spec.tamper(JSON.parse(JSON.stringify(record)))
  const refused = await resume(tampered)
  return new Map([
    [
      'setup.json',
      canonical({
        ...(setup as object),
        agent: spec.agent,
        budget: { maxSteps: 4 },
        ids: { first: 'p1-', second: 'p2-' },
        leases: { first: 'lease-1-', second: 'lease-2-', ms: LEASE_MS },
        clock: { now: NOW, agent: 0 },
        script: spec.script.second,
        runId,
        requestId,
        answer,
        recorded: { assignees: [], ttlMs: DAY, asker: 'alice' },
      }),
    ],
    ['record.json', canonical(record)],
    ['approvals.json', canonical(approvals)],
    ['outgoing.json', canonical(resumed.exchanges)],
    ['expected.jsonl', jsonl(resumed.events)],
    ['final-record.json', canonical(resumed.final)],
    [
      'tampered.json',
      canonical({
        record: tampered,
        expected: refused.events,
        finalRecord: refused.final,
        outgoing: refused.exchanges,
      }),
    ],
  ])
}

/** Replaces the carry of the record's first request with `carry`. */
function withCarry(record: RunRecord, carry: JsonValue): RunRecord {
  const state = record.state as unknown as { approvals: { carry?: JsonValue }[] }
  const [first] = state.approvals
  if (first === undefined) throw new Error('the record holds no request')
  first.carry = carry
  return record
}

const MCP_URL = 'http://deployer.test/mcp'
const MCP_STATE = 'request-state-canary-5f1c'

/** The deployer of `recover-a-question-in-a-durable-run.test.ts`: it asks once, then deploys. */
function deployer() {
  return createMcpHandler(() => {
    const server = new McpServer({ name: 'deployer', version: '1.0.0' })
    server.registerTool('deploy', { description: 'Deploys.' }, (ctx) =>
      ctx.mcpReq.inputResponses === undefined
        ? {
            resultType: 'input_required',
            inputRequests: {
              confirm: {
                method: 'elicitation/create',
                params: {
                  message: 'Deploy to production?',
                  requestedSchema: {
                    type: 'object',
                    properties: { ok: { type: 'boolean' } },
                    required: ['ok'],
                  },
                },
              },
            },
            requestState: MCP_STATE,
          }
        : { content: [{ type: 'text', text: 'deployed' }] },
    )
    return server
  })
}

/** Every scripted turn reports its usage, so that no count is an estimate. */
const USAGE = { inputTokens: 10, outputTokens: 5 }

const callDeploy: ModelStreamPart[] = [
  { type: 'tool-call', callId: 'c1', name: 'deploy', input: '{}' },
  { type: 'finish', finishReason: { unified: 'tool-calls' }, usage: USAGE },
]
const done = (text: string): ModelStreamPart[] => [
  { type: 'text-delta', delta: text },
  { type: 'finish', finishReason: { unified: 'stop' }, usage: USAGE },
]

async function mcpCase(pin: string) {
  const handler = deployer()
  let exchanges: Exchange[] = []
  const files = await durableFiles(
    {
      agent: 'deployer',
      tools: async () => {
        const recorder = recording((input, init) => handler.fetch(new Request(input, init)))
        exchanges = recorder.exchanges
        const connection = await connectMcp({
          url: MCP_URL,
          fetch: recorder.fetch,
          ids: sequentialIds('conn-'),
        })
        return connection
      },
      script: { first: [callDeploy, done('Deployed.')], second: [done('Deployed.')] },
      content: { ok: true },
      exchanges: () => exchanges,
      tamper: (record) => withCarry(record, { requestState: 'not written by lugos' }),
    },
    {
      pin,
      version: 1,
      source: 'packages/mcp/test/usage/recover-a-question-in-a-durable-run.test.ts',
      protocol: 'mcp',
      connection: { url: MCP_URL, ids: 'conn-' },
    },
  )
  return files
}

async function a2aCase(pin: string) {
  const handler = a2aServer({ card: agentCard(), executor: tckExecutor().executor })
  let exchanges: Exchange[] = []
  const call: ModelStreamPart[] = [
    {
      type: 'tool-call',
      callId: 'c1',
      name: 'weather',
      input: JSON.stringify({ message: 'tck-input-required' }),
    },
    { type: 'finish', finishReason: { unified: 'tool-calls' }, usage: USAGE },
  ]
  return withSequentialUuids(() =>
    durableFiles(
      {
        agent: 'delegator',
        tools: async () => {
          const recorder = recording(testFetch(handler).fetch as Fetch)
          exchanges = recorder.exchanges
          const { tool } = await connectA2a({
            url: AGENT_URL,
            fetch: recorder.fetch,
            headers: () => ({ Authorization: 'Bearer test-token' }),
            name: 'weather',
          })
          return { tools: [tool], close: async () => {} }
        },
        script: { first: [call, done('Sunny.')], second: [done('Sunny.')] },
        content: { reply: 'Paris' },
        exchanges: () => exchanges,
        tamper: (record) => withCarry(record, { taskId: 7 }),
      },
      {
        pin,
        version: 1,
        source: 'packages/a2a/test/acceptance/durable.test.ts',
        protocol: 'a2a',
        connection: {
          url: AGENT_URL,
          name: 'weather',
          headers: { Authorization: 'Bearer test-token' },
        },
      },
    ),
  )
}

const ORIGIN = 'http://lugos.test'
type SentRequest = {
  readonly method: 'POST'
  readonly path: string
  readonly headers: readonly (readonly [string, string])[]
  readonly body: string
}

const postOf = (path: string, body: unknown, actor: string): SentRequest => ({
  method: 'POST',
  path,
  headers: [
    ['accept', 'text/event-stream'],
    ['content-type', 'application/json'],
    ['x-actor', actor],
  ],
  body: JSON.stringify(body),
})
const requestOf = (sent: SentRequest) =>
  new Request(`${ORIGIN}${sent.path}`, {
    method: sent.method,
    headers: sent.headers.map(([name, value]) => [name, value]),
    body: sent.body,
  })

/** The router of `refusals.test.ts`, over `store`: `writer`, approvals by the `editor`. */
function router(store: MemoryApprovalStore, script: ModelStreamPart[][]) {
  const desk = createApprovals({ store, clock: movableClock(FUTURE) })
  const log: { readonly started: string[]; readonly ran: Ran[] } = { started: [], ran: [] }
  const approvals: LugosApprovals = {
    desk,
    actor: (request) => request.headers.get('x-actor') ?? new Response(null, { status: 401 }),
    canAnswer: (actor) => actor === 'editor',
    assign: () => ({ assignees: ['editor'], ttlMs: DAY }),
  }
  const writer = defineAgent<Ctx>({
    name: 'writer',
    model: fakeModel([]),
    tools: [approvalTool('publish', log)],
    budget: { maxSteps: 6 },
    clock: fixedClock(0),
    ids: sequentialIds('writer-'),
  })
  const app = new Elysia().use(
    lugos<Ctx>({
      agents: { writer },
      start: ({ resuming }) => ({
        input: 'Publish.',
        context: { marker: resuming ? 'resumed' : 'run' },
        model: fakeModel(script),
      }),
      approvals,
    }),
  )
  return { app, log }
}

async function answered(response: Response) {
  return {
    status: response.status,
    contentType: response.headers.get('content-type'),
    body: await response.text(),
  }
}

async function aguiCase(pin: string) {
  const path = '/agents/writer/runs'
  const store = memoryApprovalStore()
  const first = router(store, [toolTurn(['publish'])])
  const started = await answered(
    await first.app.handle(requestOf(postOf(path, newRunBody('r1'), 'author'))),
  )
  const approvals = JSON.parse(JSON.stringify(store.toJSON()))
  const [record] = approvals.records
  const requestId: string = record?.requestId ?? ''
  if (requestId === '') throw new Error('ag-ui: the run did not interrupt')
  const request = postOf(path, resumeBody('r1-resume', [resolved(requestId)]), 'editor')
  const refusedRequest = postOf(path, resumeBody('r1-resume', [resolved(requestId)]), 'author')
  const second = memoryApprovalStore.fromJSON(approvals)
  const resumed = router(second, [textTurn('Published.')])
  const response = await answered(await resumed.app.handle(requestOf(request)))
  const third = memoryApprovalStore.fromJSON(approvals)
  const refusing = router(third, [textTurn('Published.')])
  const refused = await answered(await refusing.app.handle(requestOf(refusedRequest)))
  return new Map([
    [
      'setup.json',
      canonical({
        pin,
        version: 1,
        source: 'packages/elysia/test/acceptance/refusals.test.ts',
        protocol: 'ag-ui',
        agent: { name: 'writer', tools: ['publish'], ids: 'writer-', budget: { maxSteps: 6 } },
        clock: FUTURE,
        actor: 'the x-actor header, else 401',
        canAnswer: "actor === 'editor'",
        assign: { assignees: ['editor'], ttlMs: DAY },
        start: { input: 'Publish.', context: { marker: 'run, or resumed on a resume' } },
        script: [textTurn('Published.')],
        interrupted: started,
      }),
    ],
    ['approvals.json', canonical(approvals)],
    ['request.json', canonical(request)],
    ['expected.json', canonical({ response, approvals: second.toJSON(), ran: resumed.log.ran })],
    [
      'refused.json',
      canonical({
        request: refusedRequest,
        response: refused,
        approvals: third.toJSON(),
        ran: refusing.log.ran,
      }),
    ],
  ])
}

/** The cross-language resume fixtures, by path. */
export async function runFixtureFiles(pin: string): Promise<Map<string, string>> {
  const files = new Map<string, string>()
  const add = (folder: string, entries: Map<string, string>) => {
    for (const [name, text] of entries) files.set(`conformance/fixtures/${folder}/${name}`, text)
  }
  add('mcp/runs/input-required', await mcpCase(pin))
  add('a2a/runs/input-required', await a2aCase(pin))
  add('ag-ui/runs/approval', await aguiCase(pin))
  return files
}

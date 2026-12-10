// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The AG-UI fixtures (ADR 0024, section 7; FR-PRO4, FR-PRO7, FR-PRO9, FR-PRO11), as the reference
// writes them:
// - `ag-ui/events.json`: each run of the event fixtures (`conformance/fixtures/events/`), its
//   lugos events in order and the SSE frames `aguiEvents` maps them to, for the client's thread
//   `thread-1` and run `agui-run-1`; an interrupted run's requests recorded with a fixed
//   `expiresAt`;
// - `ag-ui/handler.json`: exchanges with `aguiHandler` over the scripted agents of the reference's
//   test support (`packages/ag-ui/test/support/runs.ts`): a new run, a run error, an interrupt,
//   one not recorded, a pending answer, a resumed run, an activity, and the refusals before the
//   run (400, 400, 401, 500);
// - `ag-ui/router.json`: exchanges with the reference's Elysia plugin, as
//   `packages/elysia/test/acceptance/refusals.test.ts` serves its agents `writer` and `rival`: a
//   run, the approvals queue, resumes refused before the desk (404, 400, 403, 409), an
//   elicitation answered by another actor (403), `canAnswer` returning `1` (403), an accepted
//   resume, and an unknown agent (404 `Unknown agent.`). Elysia's own 404s are left out.
// Each exchange holds the request (method, path, headers, body as JSON text) and the response
// (status, content type, body text: the frames of a stream, the text of a refusal).
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  type AguiActivity,
  type AguiHandlerOptions,
  type AguiResume,
  aguiEvents,
  aguiHandler,
  type InterruptEvent,
} from '@lugos/ag-ui'
import {
  type AgentEvent,
  type ApprovalRequest,
  defineAgent,
  type JsonValue,
  type ModelPort,
  type ModelStreamPart,
  type SerializedRunState,
  type Tool,
} from '@lugos/core'
import { type LugosApprovals, lugos } from '@lugos/elysia'
import { askTool, createApprovals, memoryApprovalStore } from '@lugos/hitl'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { Elysia } from 'elysia'
import { failure, reply, tool } from '../../../typescript/packages/ag-ui/test/support/runs.ts'
import { newRunBody, resumeBody } from '../../../typescript/packages/elysia/test/support/client.ts'
import {
  ASK,
  approvalTool,
  type Ctx,
  callTurn,
  DAY,
  FUTURE,
  movableClock,
  type Ran,
  resolved,
  textTurn,
  toolTurn,
} from '../../../typescript/packages/elysia/test/support/runs.ts'

const FIXTURES = 'conformance/fixtures/ag-ui'
export const AGUI_EVENTS = `${FIXTURES}/events.json`
export const AGUI_HANDLER = `${FIXTURES}/handler.json`
export const AGUI_ROUTER = `${FIXTURES}/router.json`
const EVENTS = 'conformance/fixtures/events'

/** The client's ids in every mapped run, and the `expiresAt` recorded for each interrupt. */
export const THREAD_ID = 'thread-1'
export const AGUI_RUN_ID = 'agui-run-1'
export const EXPIRES_AT = '2200-01-02T00:00:00.000Z'

/** One SSE frame, as `domain/framing.ts` writes it. */
const frame = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`

/** Splits an event fixture's lines into runs: each from its `run.started` to its terminal event. */
function runsOf(lines: readonly { readonly type?: unknown }[]): AgentEvent[][] {
  const runs: AgentEvent[][] = []
  for (const line of lines) {
    if (typeof line.type !== 'string') continue
    if (line.type === 'run.started') runs.push([])
    runs.at(-1)?.push(line as AgentEvent)
  }
  return runs
}

/** `ag-ui/events.json`: every run of every event fixture, mapped. */
async function eventsFile(repository: string, pin: string) {
  const directories = (await readdir(join(repository, EVENTS))).sort()
  const cases: unknown[] = []
  for (const directory of directories) {
    const names = (await readdir(join(repository, EVENTS, directory))).sort()
    for (const name of names.filter((each) => each.endsWith('.jsonl'))) {
      const text = await readFile(join(repository, EVENTS, directory, name), 'utf8')
      const lines = text
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line))
      runsOf(lines.slice(1)).forEach((events, index) => {
        const requests = events.flatMap((event) =>
          event.type === 'interrupt' ? [event.request.requestId] : [],
        )
        const interrupts = Object.fromEntries(requests.map((id) => [id, { expiresAt: EXPIRES_AT }]))
        const mapped = aguiEvents(events, {
          threadId: THREAD_ID,
          runId: AGUI_RUN_ID,
          ...(requests.length > 0 && { interrupts }),
        })
        cases.push({
          source: `${EVENTS}/${directory}/${name}`,
          run: index,
          ...(requests.length > 0 && { interrupts }),
          events,
          frames: mapped.map(frame),
        })
      })
    }
  }
  return {
    pin,
    version: 1,
    source: 'packages/ag-ui/src/domain/mapping.ts',
    threadId: THREAD_ID,
    runId: AGUI_RUN_ID,
    cases,
  }
}

type Sent = {
  readonly method: string
  readonly path: string
  readonly headers: readonly (readonly [string, string])[]
  readonly body: string
}
type Answered = {
  readonly status: number
  readonly contentType: string | null
  readonly body: string
}
export type AguiExchange = {
  readonly name: string
  readonly request: Sent
  readonly response: Answered
}

const ORIGIN = 'http://lugos.test'

/** A raw POST of `body` to `path`, as the reference's tests send it, as `actor` when given. */
function post(path: string, body: unknown, actor?: string): { request: Request; sent: Sent } {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  const headers: [string, string][] = [
    ['accept', 'text/event-stream'],
    ['content-type', 'application/json'],
    ...(actor === undefined ? [] : ([['x-actor', actor]] as [string, string][])),
  ]
  const request = new Request(`${ORIGIN}${path}`, { method: 'POST', headers, body: text })
  return { request, sent: { method: 'POST', path, headers, body: text } }
}

/** A GET of `path`, as `actor` when given. */
function get(path: string, actor?: string): { request: Request; sent: Sent } {
  const headers: [string, string][] = actor === undefined ? [] : [['x-actor', actor]]
  const request = new Request(`${ORIGIN}${path}`, { headers })
  return { request, sent: { method: 'GET', path, headers, body: '' } }
}

const answered = async (response: Response): Promise<Answered> => ({
  status: response.status,
  contentType: response.headers.get('content-type'),
  body: await response.text(),
})

const RUN_PATH = '/agents/assistant/runs'

/** An agent over a scripted model, with a fixed clock and sequential ids, as the tests build it. */
const agentOf = (script: readonly (readonly ModelStreamPart[])[], tools: readonly Tool[] = []) =>
  defineAgent({
    name: 'assistant',
    model: fakeModel(script),
    tools,
    budget: { maxSteps: 5 },
    clock: fixedClock(0),
    ids: sequentialIds('lugos-'),
  })

/** A `write` tool that needs approval and returns `{ published: true }`. */
const publish: Tool = {
  name: 'publish',
  description: 'Publishes the draft.',
  inputSchema: { type: 'object' },
  effect: 'write',
  needsApproval: true,
  execute: () => ({ published: true }),
}

/** An activity for every value result of the `chart` tool. */
const chartActivity = (event: AgentEvent): AguiActivity | undefined =>
  event.type === 'tool.result' && event.result.name === 'chart' && event.result.kind === 'value'
    ? {
        messageId: `chart-${event.result.callId}`,
        activityType: 'chart',
        content: { result: event.result.output as JsonValue },
        replace: true,
      }
    : undefined

const recordAll = (events: readonly InterruptEvent[]) =>
  Object.fromEntries(events.map((event) => [event.request.requestId, { expiresAt: EXPIRES_AT }]))

/** `ag-ui/handler.json`: each case's handler, request and response. */
async function handlerFile(pin: string) {
  const exchanges: (AguiExchange & { readonly setup: unknown })[] = []
  const serve = async (
    name: string,
    setup: unknown,
    options: AguiHandlerOptions,
    request: { request: Request; sent: Sent },
  ) => {
    const response = await aguiHandler(options)(request.request)
    exchanges.push({ name, setup, request: request.sent, response: await answered(response) })
  }
  const start = () => ({ input: 'Hello' })
  const text = reply(['Hello', ', world'])
  await serve(
    'new-run',
    { script: [text] },
    { agent: agentOf([text]), start },
    post(RUN_PATH, newRunBody('run-1')),
  )
  const failed = failure('upstream down', true)
  await serve(
    'run-error',
    { script: [failed] },
    { agent: agentOf([failed]), start },
    post(RUN_PATH, newRunBody('run-2')),
  )
  const calling = reply([], [{ callId: 'c1', name: 'publish', input: '{"draft":"d1"}' }])
  const done = reply(['Published.'])
  let interrupted: SerializedRunState | undefined
  let request: ApprovalRequest | undefined
  await serve(
    'interrupt',
    { script: [calling], tools: ['publish'], expiresAt: EXPIRES_AT },
    {
      agent: agentOf([calling], [publish]),
      start,
      interrupts: (events) => {
        interrupted = events[0]?.state
        request = events[0]?.request
        return recordAll(events)
      },
    },
    post(RUN_PATH, newRunBody('run-3')),
  )
  await serve(
    'interrupt-not-recorded',
    { script: [calling], tools: ['publish'] },
    { agent: agentOf([calling], [publish]), start },
    post(RUN_PATH, newRunBody('run-4')),
  )
  if (interrupted === undefined || request === undefined) {
    throw new Error(`${AGUI_HANDLER}: the interrupt case did not interrupt`)
  }
  const state = interrupted
  const pending = request
  const entry = resolved(pending.requestId)
  await serve(
    'pending-answer',
    { pending: [{ request: pending, expiresAt: EXPIRES_AT }], lugosRunId: state.runId },
    {
      agent: agentOf([]),
      start,
      resume: () => ({
        pending: [{ request: pending, expiresAt: EXPIRES_AT }],
        runId: state.runId,
      }),
    },
    post(RUN_PATH, resumeBody('run-5', [entry])),
  )
  const resumed: AguiResume = {
    resume: state,
    approvals: { [pending.requestId]: { answer: 'approved' } },
  }
  await serve(
    'resumed-run',
    { script: [done], tools: ['publish'], resume: JSON.parse(JSON.stringify(resumed)) },
    { agent: agentOf([done], [publish]), start, resume: () => resumed },
    post(RUN_PATH, resumeBody('run-6', [entry])),
  )
  const charting = reply([], [{ callId: 'c2', name: 'chart' }])
  await serve(
    'activity',
    { script: [charting, reply(['Shown.'])], tools: ['chart'] },
    {
      agent: agentOf([charting, reply(['Shown.'])], [tool('chart', { bars: [1, 2] })]),
      start,
      activities: chartActivity,
    },
    post(RUN_PATH, newRunBody('run-7')),
  )
  await serve(
    'invalid-body',
    {},
    { agent: agentOf([]), start },
    post(RUN_PATH, { threadId: '', runId: 'run-8', messages: [] }),
  )
  await serve(
    'resume-without-hook',
    {},
    { agent: agentOf([]), start },
    post(RUN_PATH, resumeBody('run-9', [entry])),
  )
  await serve(
    'start-refuses',
    { start: 401 },
    { agent: agentOf([]), start: () => new Response('Who are you?', { status: 401 }) },
    post(RUN_PATH, newRunBody('run-10')),
  )
  await serve(
    'start-throws',
    { start: 'throws' },
    {
      agent: agentOf([]),
      start: () => {
        throw new Error('the policy service is down')
      },
    },
    post(RUN_PATH, newRunBody('run-11')),
  )
  return {
    pin,
    version: 1,
    source: 'packages/ag-ui/src/runtime/handler.ts',
    path: RUN_PATH,
    exchanges,
  }
}

/** The app of `refusals.test.ts`: `writer` and `rival`, a memory desk at 2200-01-01. */
function served() {
  const desk = createApprovals({ store: memoryApprovalStore(), clock: movableClock(FUTURE) })
  const log: { readonly started: string[]; readonly ran: Ran[] } = { started: [], ran: [] }
  const queue: ModelPort[] = []
  const policy: { canAnswer: LugosApprovals['canAnswer'] } = {
    canAnswer: (actor) => actor === 'editor',
  }
  const agent = (name: string) =>
    defineAgent<Ctx>({
      name,
      model: fakeModel([]),
      tools: [approvalTool('publish', log), approvalTool('archive', log), askTool()],
      budget: { maxSteps: 6 },
      clock: fixedClock(0),
      ids: sequentialIds(`${name}-`),
    })
  const approvals: LugosApprovals = {
    desk,
    actor: (request) => request.headers.get('x-actor') ?? new Response(null, { status: 401 }),
    canAnswer: (actor, record, answer) => policy.canAnswer(actor, record, answer),
    assign: () => ({ assignees: ['editor'], ttlMs: DAY }),
  }
  const app = new Elysia().use(
    lugos<Ctx>({
      agents: { writer: agent('writer'), rival: agent('rival') },
      start: ({ resuming }) => {
        const model = queue.shift()
        return {
          input: 'Publish.',
          context: { marker: resuming ? 'resumed' : 'run' },
          ...(model && { model }),
        }
      },
      approvals,
    }),
  )
  return { app, queue, policy, log }
}

/** The interrupt ids a run's frames list. */
function interruptIds(body: string): string[] {
  const frames = body
    .split('\n\n')
    .filter((each) => each.startsWith('data: '))
    .map((each) => JSON.parse(each.slice('data: '.length)))
  const finished = frames.find((each) => each.type === 'RUN_FINISHED')
  const listed = finished?.outcome?.interrupts
  return Array.isArray(listed) ? listed.map((each: { id: string }) => each.id) : []
}

/** `ag-ui/router.json`: the exchanges of one app, in order. */
async function routerFile(pin: string) {
  const s = served()
  const exchanges: (AguiExchange & { readonly script?: JsonValue; readonly policy?: string })[] = []
  const send = async (
    name: string,
    request: { request: Request; sent: Sent },
    extra: {
      readonly script?: readonly (readonly ModelStreamPart[])[]
      readonly policy?: string
    } = {},
  ) => {
    if (extra.script !== undefined) s.queue.push(fakeModel(extra.script))
    const response = await answered(await s.app.handle(request.request))
    exchanges.push({
      name,
      request: request.sent,
      response,
      ...(extra.script !== undefined && { script: JSON.parse(JSON.stringify(extra.script)) }),
      ...(extra.policy !== undefined && { policy: extra.policy }),
    })
    return response
  }
  const runs = '/agents/writer/runs'
  await send('run', post(runs, newRunBody('r0'), 'author'), { script: [textTurn('Hello.')] })
  const one = await send('interrupt', post(runs, newRunBody('r1'), 'author'), {
    script: [toolTurn(['publish', 'archive'])],
  })
  const two = await send('interrupt-other-run', post(runs, newRunBody('r2'), 'author'), {
    script: [toolTurn(['publish'])],
  })
  const asked = await send('elicitation', post(runs, newRunBody('r3'), 'author'), {
    script: [callTurn({ name: 'ask', input: ASK })],
  })
  const [p = '', q = ''] = interruptIds(one.body)
  const [o = ''] = interruptIds(two.body)
  const [e = ''] = interruptIds(asked.body)
  const both = [resolved(p), resolved(q)]
  await send('approvals-queue', get('/approvals', 'editor'))
  await send('another-agents-run', post('/agents/rival/runs', resumeBody('resume', both), 'editor'))
  await send(
    'unknown-request',
    post(runs, resumeBody('resume', [resolved(p), resolved('unknown')]), 'editor'),
  )
  await send('two-runs', post(runs, resumeBody('resume', [resolved(p), resolved(o)]), 'editor'))
  await send(
    'invalid-payload',
    post(runs, resumeBody('resume', [resolved(p, { answer: 'maybe' }), resolved(q)]), 'editor'),
  )
  await send(
    'elicitation-by-another-actor',
    post(runs, resumeBody('resume', [resolved(e, { action: 'decline' })]), 'editor'),
  )
  await send('actor-not-allowed', post(runs, resumeBody('resume', both), 'author'))
  s.policy.canAnswer = () => 1
  await send('can-answer-returns-1', post(runs, resumeBody('resume', both), 'editor'), {
    policy: 'canAnswer returns 1',
  })
  s.policy.canAnswer = (actor) => actor === 'editor'
  await send('accepted', post(runs, resumeBody('resume', [resolved(o)]), 'editor'), {
    script: [textTurn('Done.')],
  })
  await send(
    'already-answered',
    post(runs, resumeBody('resume', [resolved(o, { answer: 'denied', reason: 'No.' })]), 'editor'),
  )
  await send('unknown-agent', post('/agents/nobody/runs', newRunBody('r4'), 'author'))
  return {
    pin,
    version: 1,
    source: 'packages/elysia/test/acceptance/refusals.test.ts',
    setup: {
      agents: {
        writer: { tools: ['publish', 'archive', 'ask'], ids: 'writer-', budget: { maxSteps: 6 } },
        rival: { tools: ['publish', 'archive', 'ask'], ids: 'rival-', budget: { maxSteps: 6 } },
      },
      clock: FUTURE,
      actor: 'the x-actor header, else 401',
      canAnswer: "actor === 'editor', unless an exchange names another policy",
      assign: { assignees: ['editor'], ttlMs: DAY },
      start: { input: 'Publish.', context: { marker: 'run, or resumed on a resume' } },
    },
    exchanges,
  }
}

/** The AG-UI fixture files, by path. */
export async function aguiFixtures(repository: string, pin: string): Promise<Map<string, unknown>> {
  const files = new Map<string, unknown>()
  files.set(AGUI_EVENTS, await eventsFile(repository, pin))
  files.set(AGUI_HANDLER, await handlerFile(pin))
  files.set(AGUI_ROUTER, await routerFile(pin))
  return files
}

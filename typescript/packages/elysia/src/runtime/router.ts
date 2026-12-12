// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The routes of lugos agents, without a framework (ADR 0006, section 5 and amendment 2026-12-12;
// ADR 0007, sections 3, 4 and 6): an AG-UI run route per agent through `aguiHandler`, and an
// approval queue. Answers are written only by a resume, after every check passed; an elicitation
// is bound to the actor of the request that raised it. The Elysia plugin serves the same routes.
import {
  type AguiHandlerOptions,
  type AguiPending,
  type AguiRequestContext,
  type AguiResume,
  type AguiUnrecorded,
  type Awaitable,
  aguiHandler,
  type InterruptEvent,
  type RecordedInterrupts,
} from '@lugos/ag-ui'
import {
  type Agent,
  type ApprovalAnswer,
  type ApprovalRecord,
  type AuthorizationRef,
  type ConversationStore,
  LugosConfigError,
  type PartyRef,
} from '@lugos/core'
import type { AnswerInput, ApprovalDesk, RecordOptions } from '@lugos/hitl'
import { isoTime, planResume, requestOf } from '../domain/resume.ts'

/**
 * Who acts, who may answer, and who is assigned, for how long: the application's policy.
 * - `actor` resolves the caller from the request, or returns a `Response` (for example 401)
 *   sent as is; it runs before any lookup. When a run interrupts, it also resolves the asker
 *   from the request whose execution raised the interrupts; if it returns a `Response` or
 *   throws, nothing is recorded and the run ends with `interrupt_not_recorded`.
 * - `canAnswer` sees the answer the actor would give, `{ answer: 'approved', input? }` (an
 *   `input` edits the tool call), `{ answer: 'approved', content }` (an elicitation accepted),
 *   or `{ answer: 'denied', reason?, action? }`, so the application decides whether this actor
 *   may approve, edit or deny this request. It consents only by returning (or resolving to)
 *   exactly `true`; any other value refuses with 403, and a throw gives 500. An elicitation
 *   answered by anyone but its asker gets 403 before `canAnswer` is asked.
 * - `identify`, optional, is asked after `canAnswer` and before anything is written: it gives the
 *   references stored with the answer, who approves (`approver`) and the grant behind an approval
 *   (`authorization`). Both come from the application, never from the request body.
 * - `assign` gives the assignees and time to live of an interrupted run's requests, from the
 *   interrupt events, the request that raised them and its actor. An elicitation is assigned to
 *   that actor alone, whatever `assign` returns.
 * - `onRefusal`, optional, is awaited before each resume the plugin refuses before the desk: a
 *   record of another agent's run (404), a refusal of the resume plan (400, 403, 404, 409) or
 *   by `canAnswer` (403). It receives the `status`, the `actor`, the `runId` when the records
 *   read name one run, and the `requestIds` of the answers. If it throws or rejects, the answer
 *   is 500 and the desk is not called. Refusals the desk writes, the `Response`s of `actor` and
 *   `start` and a throwing `canAnswer` are not reported.
 */
export type LugosApprovals = {
  readonly desk: ApprovalDesk
  readonly actor: (request: Request) => Awaitable<string | Response>
  readonly canAnswer: (
    actor: string,
    record: ApprovalRecord,
    answer: ApprovalAnswer,
  ) => Awaitable<unknown>
  readonly identify?: (
    actor: string,
    record: ApprovalRecord,
    answer: ApprovalAnswer,
  ) => Awaitable<{ readonly approver?: PartyRef; readonly authorization?: AuthorizationRef }>
  readonly assign: (
    interrupts: readonly InterruptEvent[],
    context: { readonly request: Request; readonly actor: string },
  ) => Awaitable<RecordOptions>
  readonly onRefusal?: (refusal: {
    readonly status: 400 | 403 | 404 | 409
    readonly actor: string
    readonly runId?: string
    readonly requestIds: readonly string[]
  }) => Awaitable<void>
}

/**
 * The options of the plugin and of the router: the agents served by name, each with a distinct
 * `defineAgent` name, the `start` hook of `aguiHandler`, the optional approvals, the optional
 * `activities` function, the optional conversation store passed to every handler and an optional
 * route prefix.
 */
export type LugosOptions<Context = unknown> = {
  readonly agents: { readonly [name: string]: Agent<Context> }
  readonly start: AguiHandlerOptions<Context>['start']
  readonly approvals?: LugosApprovals
  readonly activities?: AguiHandlerOptions<Context>['activities']
  readonly conversations?: ConversationStore
  readonly prefix?: string
}

/** A refusal before the run: a status and a fixed text, never an event stream. */
const refusal = (status: number, text: string) =>
  new Response(text, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } })

const REFUSALS = {
  400: 'The resume entries are not valid.',
  403: 'The actor may not answer these requests.',
  404: 'The request or its run is unknown.',
  409: 'The requests were already answered or resumed.',
  500: 'The request could not be completed.',
} as const
const refuse = (status: keyof typeof REFUSALS) => refusal(status, REFUSALS[status])

/** The status of each refused answer write: another writer, a gone record, a desk's checks. */
const WRITTEN = { conflict: 409, missing: 404, invalid: 400, forbidden: 403 } as const

const HOOKS = ['desk', 'actor', 'canAnswer', 'assign'] as const

/**
 * Throws `LugosConfigError` naming a missing approvals hook, or an `onRefusal` that is not a
 * function: approvals fail closed.
 */
function checkApprovals(approvals: LugosApprovals | undefined) {
  if (approvals === undefined) return
  for (const hook of HOOKS) {
    if (approvals[hook] === undefined) {
      throw new LugosConfigError(`lugos: approvals.${hook} is required.`)
    }
  }
  const { onRefusal } = approvals
  if (onRefusal !== undefined && typeof onRefusal !== 'function') {
    throw new LugosConfigError('lugos: approvals.onRefusal must be a function.')
  }
}

/**
 * Throws `LugosConfigError` naming an agent name served twice: a run resumes only on the route
 * of the agent whose name its stored state records, so two agents sharing a name would accept
 * each other's resumes.
 */
function checkNames<Context>(agents: LugosOptions<Context>['agents']) {
  const seen = new Set<string>()
  for (const { name } of Object.values(agents)) {
    if (seen.has(name)) {
      throw new LugosConfigError(
        `lugos: two agents are named '${name}'; agent names must be distinct.`,
      )
    }
    seen.add(name)
  }
}

/**
 * The `resume` hook of `aguiHandler` for the agent served as `agent`: the resume order of
 * ADR 0006, section 5. A run that another agent recorded reads as unknown (404) at the lookups,
 * before anything is written, and stays resumable on its own route.
 */
function resumer<Context>(
  agent: string,
  start: LugosOptions<Context>['start'],
  { desk, actor: actorOf, canAnswer, identify, onRefusal }: LugosApprovals,
) {
  return async ({
    request,
    body,
  }: AguiRequestContext): Promise<
    Response | AguiResume<Context> | AguiPending | AguiUnrecorded
  > => {
    const actor = await actorOf(request)
    if (actor instanceof Response) return actor
    const entries = body.resume ?? []
    const records = await Promise.all(entries.map((entry) => desk.get(entry.interruptId)))
    // A run of another agent reads as unknown before any other check, so this route reveals
    // nothing about it.
    const runIds = new Set(records.flatMap((record) => (record ? [record.runId] : [])))
    // A refusal before the desk, reported first; a throw from `onRefusal` gives 500.
    const refused = async (status: 400 | 403 | 404 | 409) => {
      const [runId] = runIds.size === 1 ? runIds : []
      const requestIds = entries.map((entry) => entry.interruptId)
      await onRefusal?.({ status, actor, ...(runId !== undefined && { runId }), requestIds })
      return refuse(status)
    }
    for (const runId of runIds) {
      if ((await desk.runAgent(runId)) !== agent) return refused(404)
    }
    const plan = planResume(entries, records, actor)
    if ('status' in plan) return refused(plan.status)
    for (const { record, answer } of plan.answers) {
      if ((await canAnswer(actor, record, answer)) !== true) return refused(403)
    }
    const started = await start({ request, body, resuming: true })
    if (started instanceof Response) return started
    const inputs = new Map<string, AnswerInput>()
    for (const { record, answer } of plan.answers) {
      const by = await identify?.(actor, record, answer)
      inputs.set(record.requestId, { ...answer, ...by, actor })
    }
    for (const [requestId, input] of inputs) {
      const written = await desk.answer(requestId, input)
      // A desk refusal stops the resume; an expired request resumes as denied (`expired`).
      if (written.kind !== 'ok' && written.kind !== 'expired') return refuse(WRITTEN[written.kind])
    }
    const ready = await desk.resumeOptions(plan.runId, { agent })
    if (ready.ready) {
      const { context, model } = started
      const { resume, approvals, version, durable } = ready
      return {
        resume,
        approvals,
        release: () => desk.release(plan.runId, version),
        ...(durable !== undefined && { durable }),
        ...(context !== undefined && { context }),
        ...(model !== undefined && { model }),
      }
    }
    // Interrupts saved but never recorded go through `interrupts` again: the asker is this actor.
    if ('requests' in ready) return { unrecorded: ready.requests, runId: plan.runId }
    // A live lease or an ended run gives 409.
    if ('reason' in ready) return refuse(ready.reason === 'missing' ? 404 : 409)
    return {
      runId: plan.runId,
      pending: ready.pending.map((record) => ({
        request: requestOf(record),
        expiresAt: isoTime(record.expiresAt),
      })),
    }
  }
}

/**
 * The `interrupts` hook of `aguiHandler`: resolves the asker from the request that raised the
 * interrupts, records the requests, and returns their `expiresAt`. Without an asker it throws,
 * so nothing is recorded and the handler ends the run with `interrupt_not_recorded`.
 */
function recorder({ desk, actor: actorOf, assign }: LugosApprovals) {
  return async (
    events: readonly InterruptEvent[],
    { request }: AguiRequestContext,
  ): Promise<RecordedInterrupts> => {
    const actor = await actorOf(request)
    if (actor instanceof Response) throw new Error('the asker is not resolved')
    const options = await assign(events, { request, actor })
    const writes = await desk.record(events, { ...options, asker: actor })
    return Object.fromEntries(
      writes.map(({ record }) => [record.requestId, { expiresAt: isoTime(record.expiresAt) }]),
    )
  }
}

/** The routes both servers share: a run of the agent served as `name`, and the approval queue. */
export type Routes = {
  readonly run: (name: string | undefined, request: Request) => Awaitable<Response>
  readonly queue?: (request: Request) => Promise<Response>
}

/**
 * Builds the routes of `options`. Throws `LugosConfigError` for a missing approvals hook, an
 * `onRefusal` that is not a function or two agents with the same name.
 */
export function routesOf<Context>(options: LugosOptions<Context>): Routes {
  const { agents, start, approvals, activities, conversations } = options
  checkApprovals(approvals)
  checkNames(agents)
  const handlers = new Map<string | undefined, (request: Request) => Promise<Response>>(
    Object.entries(agents).map(([name, agent]) => [
      name,
      aguiHandler<Context>({
        agent,
        start,
        ...(approvals !== undefined && {
          resume: resumer(agent.name, start, approvals),
          interrupts: recorder(approvals),
        }),
        ...(activities !== undefined && { activities }),
        ...(conversations !== undefined && { conversations }),
      }),
    ]),
  )
  const run: Routes['run'] = (name, request) =>
    handlers.get(name)?.(request) ?? refusal(404, 'Unknown agent.')
  if (approvals === undefined) return { run }
  return {
    run,
    queue: async (request) => {
      try {
        const actor = await approvals.actor(request)
        if (actor instanceof Response) return actor
        return Response.json(await approvals.desk.queue({ assignee: actor }))
      } catch {
        return refuse(500)
      }
    },
  }
}

/**
 * The name a path segment encodes, or undefined when it does not decode. An encoded slash stays
 * encoded, as Elysia keeps it.
 */
function decoded(segment: string | undefined): string | undefined {
  try {
    return segment && decodeURIComponent(segment.replace(/%(?=2f)/gi, '%25'))
  } catch {
    return undefined
  }
}

/** The prefix as a request's path holds it: after a slash, percent-encoded. */
function pathOf(prefix: string): string {
  const url = new URL('http://localhost')
  url.pathname = prefix
  return prefix === '' ? '' : url.pathname
}

/**
 * Serves the Elysia plugin's routes from any server that takes a fetch handler, without Elysia:
 * `POST <prefix>/agents/<name>/runs` (a new run, or a resume when the body has `resume` entries;
 * 404 `Unknown agent.` for an unknown name) and, with `approvals`, the actor's queue at
 * `GET <prefix>/approvals`. Any other path or method gets 404 `Not found.`. Paths match exactly,
 * `prefix` is literal text, and `name` is percent-decoded once but for an encoded slash. It keeps
 * no state of its own and makes no network call. Throws `LugosConfigError` for a missing approvals hook, an `onRefusal` that is not a function
 * or two agents with the same name.
 */
export function aguiRouter<Context = unknown>(
  options: LugosOptions<Context>,
): (request: Request) => Promise<Response> {
  const prefix = pathOf(options.prefix ?? '')
  const { run, queue } = routesOf(options)
  return async (request) => {
    const { pathname } = new URL(request.url)
    const path = pathname.startsWith(prefix) ? pathname.slice(prefix.length) : ''
    const name = /^\/agents\/([^/]+)\/runs$/.exec(path)?.[1]
    if (name !== undefined && request.method === 'POST') return run(decoded(name), request)
    if (path === '/approvals' && request.method === 'GET' && queue) return queue(request)
    return refusal(404, 'Not found.')
  }
}

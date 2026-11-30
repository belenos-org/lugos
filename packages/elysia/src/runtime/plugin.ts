// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The Elysia plugin (ADR 0006, section 5): an AG-UI run route per agent through `aguiHandler`,
// and an approval queue. Answers are written only by a resume, after every check passed.
import {
  type AguiHandlerOptions,
  type AguiPending,
  type AguiRequestContext,
  type AguiResume,
  type Awaitable,
  aguiHandler,
  type InterruptEvent,
  type RecordedInterrupts,
} from '@lugos/ag-ui'
import { type Agent, type ApprovalAnswer, type ApprovalRecord, LugosConfigError } from '@lugos/core'
import type { ApprovalDesk, RecordOptions } from '@lugos/hitl'
import { Elysia } from 'elysia'
import { isoTime, planResume, requestOf } from '../domain/resume.ts'

/**
 * Who acts, who may answer, and who is assigned, for how long: the application's policy.
 * - `actor` resolves the caller from the request, or returns a `Response` (for example 401)
 *   sent as is; it runs before any lookup.
 * - `canAnswer` sees the answer the actor would give, `{ answer: 'approved', input? }` (an
 *   `input` edits the tool call) or `{ answer: 'denied', reason? }`, so the application decides
 *   whether this actor may approve, edit or deny this request. It consents only by returning (or
 *   resolving to) exactly `true`; any other value refuses with 403, and a throw gives 500.
 * - `assign` gives the assignees and time to live of an interrupted run's requests.
 */
export type LugosApprovals = {
  readonly desk: ApprovalDesk
  readonly actor: (request: Request) => Awaitable<string | Response>
  readonly canAnswer: (
    actor: string,
    record: ApprovalRecord,
    answer: ApprovalAnswer,
  ) => Awaitable<unknown>
  readonly assign: (interrupts: readonly InterruptEvent[]) => Awaitable<RecordOptions>
}

/**
 * The plugin's options: the agents served by name, each with a distinct `defineAgent` name, the
 * `start` hook of `aguiHandler`, the optional approvals, the optional `activities` function and
 * an optional route prefix.
 */
export type LugosOptions<Context = unknown> = {
  readonly agents: { readonly [name: string]: Agent<Context> }
  readonly start: AguiHandlerOptions<Context>['start']
  readonly approvals?: LugosApprovals
  readonly activities?: AguiHandlerOptions<Context>['activities']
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

const HOOKS = ['desk', 'actor', 'canAnswer', 'assign'] as const

/** Throws `LugosConfigError` naming each missing approvals hook: approvals fail closed. */
function checkApprovals(approvals: LugosApprovals | undefined) {
  if (approvals === undefined) return
  for (const hook of HOOKS) {
    if (approvals[hook] === undefined) {
      throw new LugosConfigError(`lugos: approvals.${hook} is required.`)
    }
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
  { desk, actor: actorOf, canAnswer }: LugosApprovals,
) {
  return async ({
    request,
    body,
  }: AguiRequestContext): Promise<Response | AguiResume<Context> | AguiPending> => {
    const actor = await actorOf(request)
    if (actor instanceof Response) return actor
    const entries = body.resume ?? []
    const records = await Promise.all(entries.map((entry) => desk.get(entry.interruptId)))
    // A run of another agent reads as unknown before any other check, so this route reveals
    // nothing about it.
    const runIds = new Set(records.flatMap((record) => (record ? [record.runId] : [])))
    for (const runId of runIds) {
      if ((await desk.runAgent(runId)) !== agent) return refuse(404)
    }
    const plan = planResume(entries, records, actor)
    if ('status' in plan) return refuse(plan.status)
    for (const { record, answer } of plan.answers) {
      if ((await canAnswer(actor, record, answer)) !== true) return refuse(403)
    }
    const started = await start({ request, body, resuming: true })
    if (started instanceof Response) return started
    for (const { record, answer } of plan.answers) {
      const written = await desk.answer(record.requestId, { ...answer, actor })
      if (written.kind === 'conflict') return refuse(409)
      if (written.kind === 'missing') return refuse(404)
    }
    const ready = await desk.resumeOptions(plan.runId, { agent })
    if (ready.ready) {
      const { context, model } = started
      return {
        resume: ready.resume,
        approvals: ready.approvals,
        ...(context !== undefined && { context }),
        ...(model !== undefined && { model }),
      }
    }
    if ('reason' in ready) return refuse(ready.reason === 'claimed' ? 409 : 404)
    return {
      runId: plan.runId,
      pending: ready.pending.map((record) => ({
        request: requestOf(record),
        expiresAt: isoTime(record.expiresAt),
      })),
    }
  }
}

/** The `interrupts` hook of `aguiHandler`: records the requests, returns their `expiresAt`. */
function recorder({ desk, assign }: LugosApprovals) {
  return async (events: readonly InterruptEvent[]): Promise<RecordedInterrupts> => {
    const writes = await desk.record(events, await assign(events))
    return Object.fromEntries(
      writes.map(({ record }) => [record.requestId, { expiresAt: isoTime(record.expiresAt) }]),
    )
  }
}

/**
 * Returns an Elysia plugin serving each agent at `POST <prefix>/agents/<name>/runs` over AG-UI
 * (a new run, or a resume when the body has `resume` entries; 404 for an unknown name) and, with
 * `approvals`, the actor's queue at `GET <prefix>/approvals`. It keeps no state of its own and
 * makes no network call: the approval store is the caller's adapter. Throws `LugosConfigError`
 * for a missing approvals hook or two agents with the same name.
 */
export function lugos<Context = unknown>(options: LugosOptions<Context>): Elysia<string> {
  const { agents, start, approvals, activities, prefix = '' } = options
  checkApprovals(approvals)
  checkNames(agents)
  const handlers = new Map(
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
      }),
    ]),
  )
  const app = new Elysia({ prefix }).post(
    '/agents/:name/runs',
    ({ params, request }) => handlers.get(params.name)?.(request) ?? refusal(404, 'Unknown agent.'),
    { parse: 'none' },
  )
  if (approvals === undefined) return app
  return app.get('/approvals', async ({ request }) => {
    try {
      const actor = await approvals.actor(request)
      if (actor instanceof Response) return actor
      return Response.json(await approvals.desk.queue({ assignee: actor }))
    } catch {
      return refuse(500)
    }
  })
}

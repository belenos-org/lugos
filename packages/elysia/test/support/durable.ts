// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Durable runs behind the plugin (ADR 0008, section 8): app instances over one approval store and
// one `memoryRunStore`, each standing for a process. A test kills an instance right after a run
// store write it chooses is applied: that write, and every later run store call of the instance,
// never settles, so the instance's run stops there, as if its process had died.
import type { AguiStartContext, InterruptEvent } from '@lugos/ag-ui'
import {
  defineAgent,
  type ModelPort,
  type ModelStreamPart,
  type RunStore,
  type RunWrite,
} from '@lugos/core'
import { createApprovals, memoryApprovalStore, memoryRunStore } from '@lugos/hitl'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { Elysia } from 'elysia'
import { lugos } from '../../src/index.ts'
import { type App, newRunBody, rawRequest, resumeBody } from './client.ts'
import { approvalTool, type Ctx, DAY, FUTURE, latch, movableClock, type Ran } from './runs.ts'

/** The lease length of every instance's desk. */
export const LEASE_MS = 60_000

/** Kills an instance once a write applies an outcome to a journal entry: a settle. */
export const afterSettle = (update: RunWrite) => update.entry?.outcome !== undefined

/** Kills an instance once a write adds an entry without outcome: a begin. */
export const afterBegin = (update: RunWrite) =>
  update.entry !== undefined && update.entry.outcome === undefined

/** Kills an instance once a write saves an interrupt state. */
export const afterInterrupt = (update: RunWrite) => update.status === 'interrupted'

const never = <T>() => new Promise<T>(() => {})

/**
 * Stores, a movable clock at 2200-01-01 and a tool log shared by every instance. `assigned`
 * records each `assign` call: the actor it saw and the request ids it assigned.
 */
export function durableWorld(tools: readonly string[] = ['publish']) {
  const clock = movableClock(FUTURE)
  const approvalStore = memoryApprovalStore()
  const runStore = memoryRunStore()
  const started: string[] = []
  const ran: Ran[] = []
  const log = { started, ran }
  const assigned: { readonly actor: string; readonly requests: readonly string[] }[] = []

  /**
   * An app serving the agent `writer` through the plugin, with a desk over the shared stores
   * whose lease owners and run ids carry `name`. `start` gives a new run `desk.durableRun()` and
   * the next queued model, if any. The actor is the `x-actor` header, else 401; only `editor`
   * may answer, and every request is assigned to `editor` for a day.
   */
  function instance(name: string) {
    const killed = latch()
    let dead = false
    let killAfter: ((update: RunWrite) => boolean) | undefined
    const runs: RunStore = {
      create: (record) => (dead ? never() : runStore.create(record)),
      load: (runId) => (dead ? never() : runStore.load(runId)),
      acquire: (runId, version, lease, now) =>
        dead ? never() : runStore.acquire(runId, version, lease, now),
      async write(runId, lease, update) {
        if (dead) return never()
        const written = await runStore.write(runId, lease, update)
        if (killAfter?.(update) !== true) return written
        dead = true
        killed.open()
        return never()
      },
    }
    const desk = createApprovals({
      store: approvalStore,
      clock,
      runs: { store: runs, ids: sequentialIds(`${name}-owner-`), leaseMs: LEASE_MS },
    })
    const writer = defineAgent<Ctx>({
      name: 'writer',
      model: fakeModel([]),
      tools: tools.map((tool) => approvalTool(tool, log)),
      budget: { maxSteps: 6 },
      clock: fixedClock(0),
      ids: sequentialIds(`${name}-`),
    })
    const queue: ModelPort[] = []
    const start = ({ resuming }: AguiStartContext) => {
      const model = queue.shift()
      return {
        input: 'Publish the summary.',
        context: { marker: name },
        ...(model !== undefined && { model }),
        ...(!resuming && { durable: desk.durableRun() }),
      }
    }
    const assign = (events: readonly InterruptEvent[], context: { readonly actor: string }) => {
      assigned.push({ actor: context.actor, requests: events.map((e) => e.request.requestId) })
      return { assignees: ['editor'], ttlMs: DAY }
    }
    const app: App = new Elysia().use(
      lugos<Ctx>({
        agents: { writer },
        start,
        approvals: {
          desk,
          actor: (request) => request.headers.get('x-actor') ?? new Response(null, { status: 401 }),
          canAnswer: (actor) => actor === 'editor',
          assign,
        },
      }),
    )
    return {
      app,
      desk,
      /** Resolves once the instance is killed. */
      killed: killed.promise,
      /** Kills the instance right after the first later write that `when` matches is applied. */
      killAfter(when: (update: RunWrite) => boolean) {
        killAfter = when
      },
      /** Queues a scripted model for the next run of this instance and returns it. */
      next(...turns: readonly (readonly ModelStreamPart[])[]) {
        const model = fakeModel(turns)
        queue.push(model)
        return model
      },
      /** Posts a raw new run as `actor` (default `editor`). */
      newRun: (runId: string, actor = 'editor') =>
        app.handle(rawRequest('/agents/writer/runs', newRunBody(runId), { actor })),
      /** Posts a raw resume as `actor` (default `editor`). */
      resume: (entries: readonly unknown[], runId: string, actor = 'editor') =>
        app.handle(rawRequest('/agents/writer/runs', resumeBody(runId, entries), { actor })),
    }
  }

  /** The lease the run store holds for `runId`, if any. */
  const lease = async (runId: string) => (await runStore.load(runId))?.lease

  /** The stored approval record of `requestId`. */
  const record = (requestId: string) => approvalStore.get(requestId)

  return { clock, runStore, log, assigned, instance, lease, record }
}

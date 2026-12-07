// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Reference managed run and approval stores written for the tests of the lifecycle and opaque-
// field contracts (ADR 0017, sections 3 to 5), generic in their state and ask slots. The memory
// stores that ship are @lugos/hitl's, which runs the same contracts (FR-GOV2 to FR-GOV7).
import type {
  ApprovalRecord,
  Clock,
  Elicitation,
  RunRecord,
  SerializedRunState,
  StoredRun,
} from '@lugos/core'
import type {
  ManagedApprovalStoreShape,
  ManagedRunStoreShape,
  ScopeShape,
  SummaryShape,
} from '@lugos/testing/contracts'
import { checkPrune, page, tenantOf } from '../../../src/managed.ts'

type Meta = { updatedAt: number; labels: Readonly<Record<string, string>> }

/** Per-tenant tables of records and of their metadata, stamped with `clock`. */
function tables<Value>(clock: Clock) {
  const tenants = new Map<string, { values: Map<string, Value>; meta: Map<string, Meta> }>()
  const of = (scope?: ScopeShape) => {
    const key = tenantOf(scope)
    const table = tenants.get(key) ?? {
      values: new Map<string, Value>(),
      meta: new Map<string, Meta>(),
    }
    tenants.set(key, table)
    return table
  }
  const stamp = (id: string, scope?: ScopeShape) => {
    const { meta } = of(scope)
    meta.set(id, { updatedAt: clock.now(), labels: meta.get(id)?.labels ?? { ...scope?.labels } })
  }
  const summaries = (scope: ScopeShape | undefined, status?: (id: string) => RunRecord['status']) =>
    [...of(scope).meta].map(
      ([id, meta]): SummaryShape => ({ id, ...meta, ...(status && { status: status(id) }) }),
    )
  return { of, stamp, summaries }
}

type RunOf<State> = Omit<RunRecord, 'state'> & { readonly state: State }

/** A managed run store following every rule of the port and of ADR 0017. */
export function referenceManagedRunStore<State = SerializedRunState>(
  clock: Clock,
): ManagedRunStoreShape<State> {
  const { of, stamp, summaries } = tables<RunOf<State>>(clock)
  return {
    kind: 'run',
    async create(record, scope) {
      if (of(scope).values.has(record.runId)) return { kind: 'conflict' }
      of(scope).values.set(record.runId, record)
      stamp(record.runId, scope)
      return { kind: 'ok' }
    },
    load: async (runId, scope) => of(scope).values.get(runId),
    async acquire(runId, version, lease, now, scope) {
      const record = of(scope).values.get(runId)
      if (record === undefined) return { kind: 'missing' }
      const held = record.lease !== undefined && now < record.lease.expiresAt
      if (record.version !== version || record.status === 'ended' || held) {
        return { kind: 'conflict', record }
      }
      const acquired = { ...record, version: version + 1, lease, status: 'running' } as const
      of(scope).values.set(runId, acquired)
      stamp(runId, scope)
      return { kind: 'ok', record: acquired }
    },
    async write(runId, { owner, version }, { entry, expiresAt, ...fields }, scope) {
      const record = of(scope).values.get(runId)
      if (record?.status === 'ended' || record?.lease?.owner !== owner) return { kind: 'lost' }
      if (record.version !== version) return { kind: 'lost' }
      const { lease: _, ...kept } = record
      const journal = entry
        ? [...record.journal.filter((held) => held.key !== entry.key), entry]
        : record.journal
      const lease = expiresAt === null ? {} : { lease: { owner, expiresAt } }
      of(scope).values.set(runId, { ...kept, ...fields, journal, ...lease })
      stamp(runId, scope)
      return { kind: 'ok' }
    },
    async delete(id, scope) {
      of(scope).meta.delete(id)
      return { kind: of(scope).values.delete(id) ? 'ok' : 'missing' }
    },
    async prune(query, scope) {
      checkPrune(query)
      const { before, limit, status = ['ended'] } = query
      const deleted = summaries(scope, (id) => of(scope).values.get(id)?.status ?? 'running')
        .filter((item) => item.updatedAt < before && item.status !== 'running')
        .filter((item) => item.status !== undefined && status.some((s) => s === item.status))
        .slice(0, limit)
        .map((item) => item.id)
      for (const id of deleted) await this.delete(id, scope)
      return { deleted }
    },
    list: async (query, scope) =>
      page(
        summaries(scope, (id) => of(scope).values.get(id)?.status ?? 'running'),
        query,
      ),
  }
}

type RequestOf<Ask> = Omit<ApprovalRecord, 'elicitation'> & { readonly elicitation?: Ask }
type StoredOf<State> = Omit<StoredRun, 'state'> & { readonly state: State }

/** A managed approval store following every rule of the port and of ADR 0017. */
export function referenceManagedApprovalStore<State = SerializedRunState, Ask = Elicitation>(
  clock: Clock,
): ManagedApprovalStoreShape<State, Ask> {
  const runs = tables<StoredOf<State>>(clock)
  const records = tables<RequestOf<Ask>>(clock)
  const forRun = (runId: string, scope?: ScopeShape) =>
    [...records.of(scope).values.values()].filter((record) => record.runId === runId)
  return {
    kind: 'approval',
    async saveRun(runId, state, scope) {
      const version = (runs.of(scope).values.get(runId)?.version ?? 0) + 1
      runs.of(scope).values.set(runId, { state, version, claimed: false })
      runs.stamp(runId, scope)
    },
    loadRun: async (runId, scope) => runs.of(scope).values.get(runId),
    async claimRun(runId, version, scope) {
      const run = runs.of(scope).values.get(runId)
      if (run === undefined) return { kind: 'missing' }
      if (run.claimed || run.version !== version) return { kind: 'conflict', run }
      const claimed = { ...run, claimed: true }
      runs.of(scope).values.set(runId, claimed)
      runs.stamp(runId, scope)
      return { kind: 'ok', run: claimed }
    },
    async put(record, scope) {
      const stored = records.of(scope).values.get(record.requestId)
      if (stored !== undefined) return { kind: 'conflict', record: stored }
      records.of(scope).values.set(record.requestId, record)
      records.stamp(record.requestId, scope)
      return { kind: 'ok', record }
    },
    get: async (requestId, scope) => records.of(scope).values.get(requestId),
    async answer(requestId, version, update, scope) {
      const stored = records.of(scope).values.get(requestId)
      if (stored === undefined) return { kind: 'missing' }
      if (stored.version !== version) return { kind: 'conflict', record: stored }
      const record = { ...stored, ...update, version: version + 1 }
      records.of(scope).values.set(requestId, record)
      records.stamp(requestId, scope)
      return { kind: 'ok', record }
    },
    pendingFor: async ({ assignee }, scope) =>
      [...records.of(scope).values.values()]
        .filter((r) => r.status === 'pending' && (!assignee || r.assignees.includes(assignee)))
        .sort((a, b) => a.createdAt - b.createdAt),
    forRun: async (runId, scope) => forRun(runId, scope),
    async delete(id, scope) {
      const held = runs.of(scope).values.delete(id) || forRun(id, scope).length > 0
      runs.of(scope).meta.delete(id)
      for (const { requestId } of forRun(id, scope)) {
        records.of(scope).values.delete(requestId)
        records.of(scope).meta.delete(requestId)
      }
      return { kind: held ? 'ok' : 'missing' }
    },
    async prune(query, scope) {
      checkPrune(query)
      const { before, limit } = query
      const deleted = (await this.list({ limit: 1_000 }, scope)).items
        .filter((unit) => unit.updatedAt < before && runs.of(scope).values.has(unit.id))
        .filter(
          ({ id }) =>
            !forRun(id, scope).some((r) => r.status === 'pending' && r.expiresAt > before),
        )
        .slice(0, limit)
        .map((unit) => unit.id)
      for (const id of deleted) await this.delete(id, scope)
      return { deleted }
    },
    async list(query, scope) {
      const units = new Map(runs.summaries(scope).map((item) => [item.id, item]))
      for (const item of records.summaries(scope)) {
        const runId = records.of(scope).values.get(item.id)?.runId ?? item.id
        const unit = units.get(runId)
        if (!unit || unit.updatedAt < item.updatedAt)
          units.set(runId, { ...item, id: runId, labels: unit?.labels ?? item.labels })
      }
      return page([...units.values()], query)
    },
  }
}

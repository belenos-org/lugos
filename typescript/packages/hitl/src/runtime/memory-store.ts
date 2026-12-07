// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The reference in-memory ApprovalStore (ADR 0004, section 4), managed when given a clock (ADR
// 0017, section 5). `toJSON` and `fromJSON` let a test simulate a restart; durable stores are the
// caller's adapters.
import type { ApprovalStore, Clock, Elicitation, SerializedRunState } from '@lugos/core'
import {
  type ApprovalRecordOf,
  checkPrune,
  type LabelsShape,
  type ManagedApprovalStoreShape,
  page,
  type Row,
  type StoredRunOf,
  type SummaryShape,
  table,
} from './managed.ts'

/** What a row of the JSON form keeps beside its value; absent in a form written before M14. */
type Meta = { readonly tenant?: string; readonly labels?: LabelsShape; readonly updatedAt?: number }

/** The JSON form of a memory store, as `toJSON` returns it and `fromJSON` reads it. */
export type MemoryApprovalStoreJSON<State = SerializedRunState, Ask = Elicitation> = {
  readonly runs: readonly (StoredRunOf<State> & { readonly runId: string } & {
    readonly tenant?: string
    readonly labels?: LabelsShape
    readonly updatedAt?: number
  })[]
  readonly records: readonly (ApprovalRecordOf<Ask> & {
    readonly tenant?: string
    readonly labels?: LabelsShape
    readonly updatedAt?: number
  })[]
}

/** An in-memory `ApprovalStore` that serializes to JSON. */
export type MemoryApprovalStore = ApprovalStore & { toJSON(): MemoryApprovalStoreJSON }

/** A managed in-memory approval store that serializes to JSON, tenants, labels and times included. */
export type ManagedMemoryApprovalStore<
  State = SerializedRunState,
  Ask = Elicitation,
> = ManagedApprovalStoreShape<State, Ask> & { toJSON(): MemoryApprovalStoreJSON<State, Ask> }

const row = <Value>(id: string, value: Value, meta: Meta): Row<Value> => ({
  id,
  value,
  ...(meta.tenant !== undefined && { tenant: meta.tenant }),
  labels: meta.labels ?? {},
  updatedAt: meta.updatedAt ?? 0,
})
const meta = ({ tenant, labels, updatedAt }: Row<unknown>) => ({
  ...(tenant !== undefined && { tenant }),
  labels,
  updatedAt,
})

function create<State, Ask>(
  json: MemoryApprovalStoreJSON<State, Ask>,
  clock: Clock,
): ManagedMemoryApprovalStore<State, Ask> {
  const runs = table<StoredRunOf<State>>(
    clock,
    json.runs.map((entry) => {
      const { runId, tenant: _t, labels: _l, updatedAt: _u, ...run } = entry
      return row(runId, run, entry)
    }),
  )
  const records = table<ApprovalRecordOf<Ask>>(
    clock,
    json.records.map((entry) => {
      const { tenant: _t, labels: _l, updatedAt: _u, ...record } = entry
      return row(record.requestId, record, entry)
    }),
  )
  const forRun = (runId: string, scope?: Parameters<typeof runs.rows>[0]) =>
    records.rows(scope).filter((held) => held.value.runId === runId)
  /** One summary per run id: its last write, and the labels of its first written part. */
  const units = (scope?: Parameters<typeof runs.rows>[0]) => {
    const byRun = new Map<string, SummaryShape>()
    for (const held of [...runs.rows(scope), ...records.rows(scope)]) {
      const id = 'runId' in held.value ? held.value.runId : held.id
      const unit = byRun.get(id)
      const updatedAt = Math.max(unit?.updatedAt ?? 0, held.updatedAt)
      byRun.set(id, { id, updatedAt, labels: unit?.labels ?? held.labels })
    }
    return [...byRun.values()]
  }
  /** Deletes a run id's unit, its stored run and its records; whether any was there. */
  const remove = (runId: string, scope?: Parameters<typeof runs.rows>[0]) => {
    const parts = forRun(runId, scope)
    const stored = runs.delete(runId, scope)
    for (const held of parts) records.delete(held.id, scope)
    return stored || parts.length > 0
  }
  return {
    kind: 'approval',
    async saveRun(runId, state, scope) {
      const version = (runs.get(runId, scope)?.version ?? 0) + 1
      runs.set(runId, { state, version, claimed: false }, scope)
    },
    async loadRun(runId, scope) {
      return runs.get(runId, scope)
    },
    async claimRun(runId, version, scope) {
      const run = runs.get(runId, scope)
      if (run === undefined) return { kind: 'missing' }
      if (run.claimed || run.version !== version) return { kind: 'conflict', run }
      const claimed = { ...run, claimed: true }
      runs.set(runId, claimed, scope)
      return { kind: 'ok', run: claimed }
    },
    async put(record, scope) {
      const stored = records.get(record.requestId, scope)
      if (stored !== undefined) return { kind: 'conflict', record: stored }
      records.set(record.requestId, record, scope)
      return { kind: 'ok', record }
    },
    async get(requestId, scope) {
      return records.get(requestId, scope)
    },
    async answer(requestId, version, update, scope) {
      const stored = records.get(requestId, scope)
      if (stored === undefined) return { kind: 'missing' }
      if (stored.version !== version) return { kind: 'conflict', record: stored }
      const record = { ...stored, ...update, version: version + 1 }
      records.set(requestId, record, scope)
      return { kind: 'ok', record }
    },
    async pendingFor({ assignee }, scope) {
      return records
        .rows(scope)
        .map((held) => held.value)
        .filter((record) => record.status === 'pending')
        .filter((record) => assignee === undefined || record.assignees.includes(assignee))
        .sort((a, b) => a.createdAt - b.createdAt)
    },
    async forRun(runId, scope) {
      return forRun(runId, scope).map((held) => held.value)
    },
    async delete(runId, scope) {
      return { kind: remove(runId, scope) ? 'ok' : 'missing' }
    },
    async prune(query, scope) {
      checkPrune(query)
      const { before, limit } = query
      const answerable = (runId: string) =>
        forRun(runId, scope).some(
          ({ value }) => value.status === 'pending' && value.expiresAt > before,
        )
      const deleted = units(scope)
        .filter((unit) => unit.updatedAt < before && runs.get(unit.id, scope) !== undefined)
        .filter((unit) => !answerable(unit.id))
        .slice(0, limit)
        .map((unit) => unit.id)
      for (const id of deleted) remove(id, scope)
      return { deleted }
    },
    async list(query, scope) {
      return page(units(scope), query)
    },
    toJSON: () => ({
      runs: runs.all().map((held) => ({ runId: held.id, ...held.value, ...meta(held) })),
      records: records.all().map((held) => ({ ...held.value, ...meta(held) })),
    }),
  }
}

/** The plain store over a managed one, as `memoryApprovalStore` returned it before M14. */
function plain<State, Ask>(
  store: ManagedMemoryApprovalStore<State, Ask>,
): Omit<ManagedMemoryApprovalStore<State, Ask>, 'kind' | 'delete' | 'prune' | 'list'> {
  const { saveRun, loadRun, claimRun, put, get, answer, pendingFor, forRun } = store
  // The JSON form of a store written before M14: no labels and no times.
  const toJSON = () => ({
    runs: store.toJSON().runs.map(({ labels: _l, updatedAt: _u, ...run }) => run),
    records: store.toJSON().records.map(({ labels: _l, updatedAt: _u, ...record }) => record),
  })
  return { saveRun, loadRun, claimRun, put, get, answer, pendingFor, forRun, toJSON }
}

const NO_CLOCK: Clock = { now: () => 0 }

/**
 * Returns an empty in-memory `ApprovalStore`. Given a `clock`, it is a managed store: each method
 * takes an optional last scope whose tenant is a partition of its own, every write stamps
 * `updatedAt` with `clock`, and `delete`, `prune` and `list` act on run ids (a run's stored run
 * and every approval record of the run). `State` and `Ask` type the state and ask slots.
 */
function memory(): MemoryApprovalStore
function memory<State = SerializedRunState, Ask = Elicitation>(options: {
  readonly clock: Clock
}): ManagedMemoryApprovalStore<State, Ask>
function memory<State, Ask>(options?: {
  readonly clock: Clock
}): ManagedMemoryApprovalStore<State, Ask> | ReturnType<typeof plain<State, Ask>> {
  return options === undefined
    ? plain(create<State, Ask>({ runs: [], records: [] }, NO_CLOCK))
    : create<State, Ask>({ runs: [], records: [] }, options.clock)
}

/**
 * Returns a store holding what a store's `toJSON()` returned, for example after a
 * `JSON.stringify` round trip. A JSON form written before M14 loads as unscoped records with no
 * labels and `updatedAt` 0. Given a `clock`, the store is managed, as `memoryApprovalStore`'s.
 */
function fromJSON(json: MemoryApprovalStoreJSON): MemoryApprovalStore
function fromJSON<State = SerializedRunState, Ask = Elicitation>(
  json: MemoryApprovalStoreJSON<State, Ask>,
  options: { readonly clock: Clock },
): ManagedMemoryApprovalStore<State, Ask>
function fromJSON<State, Ask>(
  json: MemoryApprovalStoreJSON<State, Ask>,
  options?: { readonly clock: Clock },
): ManagedMemoryApprovalStore<State, Ask> | ReturnType<typeof plain<State, Ask>> {
  return options === undefined ? plain(create(json, NO_CLOCK)) : create(json, options.clock)
}
export const memoryApprovalStore: {
  (): MemoryApprovalStore
  <State = SerializedRunState, Ask = Elicitation>(options: {
    readonly clock: Clock
  }): ManagedMemoryApprovalStore<State, Ask>
  fromJSON: {
    (json: MemoryApprovalStoreJSON): MemoryApprovalStore
    <State = SerializedRunState, Ask = Elicitation>(
      json: MemoryApprovalStoreJSON<State, Ask>,
      options: { readonly clock: Clock },
    ): ManagedMemoryApprovalStore<State, Ask>
  }
} = Object.assign(memory, { fromJSON })

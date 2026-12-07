// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The shapes of managed run and approval stores (ADR 0017, sections 2 to 5), declared
// structurally: this package cannot import @lugos/governance, whose types are assignable to these
// and back (a type test there checks it). Also the tenant tables, paging and validation that the
// memory stores share.
import {
  type ApprovalRecord,
  type ApprovalUpdate,
  type Clock,
  type Elicitation,
  type Lease,
  LugosConfigError,
  type RunRecord,
  type RunWrite,
  type SerializedRunState,
  type StoredRun,
} from '@lugos/core'

/** A record's labels: the caller's string metadata, never read by lugos. */
export type LabelsShape = Readonly<Record<string, string>>
/** A managed store method's scope: `tenant` partitions every method, absent included. */
export type ScopeShape = { readonly tenant?: string; readonly labels?: LabelsShape }
/** One listed unit. */
export type SummaryShape = {
  readonly id: string
  readonly updatedAt: number
  readonly labels: LabelsShape
  readonly status?: RunRecord['status']
}
/** `list`'s query: an integer `limit` from 1 to 1,000, an opaque `cursor`, closed filters. */
export type ListQueryShape = {
  readonly limit: number
  readonly cursor?: string
  readonly labels?: LabelsShape
  readonly updatedBefore?: number
  readonly updatedAfter?: number
  readonly status?: readonly RunRecord['status'][]
}
/** `prune`'s query: units last written before a finite `before`. */
export type PruneQueryShape = {
  readonly before: number
  readonly limit?: number
  readonly status?: readonly ('ended' | 'interrupted')[]
}

/** The lifecycle methods of a managed store. */
export interface LifecycleShape {
  delete(id: string, scope?: ScopeShape): Promise<{ readonly kind: 'ok' | 'missing' }>
  prune(
    query: PruneQueryShape,
    scope?: ScopeShape,
  ): Promise<{ readonly deleted: readonly string[] }>
  list(
    query: ListQueryShape,
    scope?: ScopeShape,
  ): Promise<{ readonly items: readonly SummaryShape[]; readonly cursor?: string }>
}

/** `RunRecord` with a state of type `State`. */
export type RunRecordOf<State> = Omit<RunRecord, 'state'> & { readonly state: State }
/** `StoredRun` with a state of type `State`. */
export type StoredRunOf<State> = Omit<StoredRun, 'state'> & { readonly state: State }
/** `ApprovalRecord` with an elicitation of type `Ask`. */
export type ApprovalRecordOf<Ask> = Omit<ApprovalRecord, 'elicitation'> & {
  readonly elicitation?: Ask
}

/** A managed run store, with `State` the type of its state slot. */
export interface ManagedRunStoreShape<State = SerializedRunState> extends LifecycleShape {
  readonly kind: 'run'
  create(
    record: RunRecordOf<State>,
    scope?: ScopeShape,
  ): Promise<{ readonly kind: 'ok' | 'conflict' }>
  load(runId: string, scope?: ScopeShape): Promise<RunRecordOf<State> | undefined>
  acquire(
    runId: string,
    version: number,
    lease: Omit<Lease, 'version'>,
    now: number,
    scope?: ScopeShape,
  ): Promise<
    | { readonly kind: 'ok' | 'conflict'; readonly record: RunRecordOf<State> }
    | { readonly kind: 'missing' }
  >
  write(
    runId: string,
    lease: Omit<Lease, 'expiresAt'>,
    update: Omit<RunWrite, 'state'> & { readonly state?: State },
    scope?: ScopeShape,
  ): Promise<{ readonly kind: 'ok' | 'lost' }>
}

/** A managed approval store, with `State` and `Ask` the types of its state and ask slots. */
export interface ManagedApprovalStoreShape<State = SerializedRunState, Ask = Elicitation>
  extends LifecycleShape {
  readonly kind: 'approval'
  saveRun(runId: string, state: State, scope?: ScopeShape): Promise<void>
  loadRun(runId: string, scope?: ScopeShape): Promise<StoredRunOf<State> | undefined>
  claimRun(
    runId: string,
    version: number,
    scope?: ScopeShape,
  ): Promise<
    | { readonly kind: 'ok' | 'conflict'; readonly run: StoredRunOf<State> }
    | { readonly kind: 'missing' }
  >
  put(
    record: ApprovalRecordOf<Ask>,
    scope?: ScopeShape,
  ): Promise<{ readonly kind: 'ok' | 'conflict'; readonly record: ApprovalRecordOf<Ask> }>
  get(requestId: string, scope?: ScopeShape): Promise<ApprovalRecordOf<Ask> | undefined>
  answer(
    requestId: string,
    version: number,
    update: ApprovalUpdate,
    scope?: ScopeShape,
  ): Promise<
    | { readonly kind: 'ok' | 'conflict'; readonly record: ApprovalRecordOf<Ask> }
    | { readonly kind: 'missing' }
  >
  pendingFor(
    query: { readonly assignee?: string },
    scope?: ScopeShape,
  ): Promise<readonly ApprovalRecordOf<Ask>[]>
  forRun(runId: string, scope?: ScopeShape): Promise<readonly ApprovalRecordOf<Ask>[]>
}

/** What a memory store keeps beside a value: its tenant, labels and last write time. */
export type Row<Value> = {
  readonly id: string
  readonly value: Value
  readonly tenant?: string
  readonly labels: LabelsShape
  readonly updatedAt: number
}

const fail = (what: string): never => {
  throw new LugosConfigError(`memory store: ${what}`)
}
const isLimit = (limit: number) => Number.isInteger(limit) && limit >= 1 && limit <= 1_000

/** The tenant of a scope; the empty tenant is refused. */
function tenantOf(scope: ScopeShape | undefined): string | undefined {
  if (scope?.tenant === '') fail('the tenant is the empty string')
  return scope?.tenant
}

/** Values by tenant and id, each stamped with `clock` on every write. */
export function table<Value>(clock: Clock, rows: readonly Row<Value>[] = []) {
  const key = (id: string, tenant: string | undefined) => JSON.stringify([tenant ?? null, id])
  const held = new Map(rows.map((row) => [key(row.id, row.tenant), row]))
  return {
    get: (id: string, scope?: ScopeShape) => held.get(key(id, tenantOf(scope)))?.value,
    set(id: string, value: Value, scope?: ScopeShape) {
      const tenant = tenantOf(scope)
      const labels = held.get(key(id, tenant))?.labels ?? { ...scope?.labels }
      const row = { id, value, labels, updatedAt: clock.now() }
      held.set(key(id, tenant), tenant === undefined ? row : { ...row, tenant })
    },
    delete: (id: string, scope?: ScopeShape) => held.delete(key(id, tenantOf(scope))),
    /** The rows of the scope's tenant. */
    rows(scope?: ScopeShape): Row<Value>[] {
      const tenant = tenantOf(scope)
      return [...held.values()].filter((row) => row.tenant === tenant)
    },
    all: () => [...held.values()],
  }
}

/** Validates a prune query. */
export function checkPrune({ before, limit }: PruneQueryShape): void {
  if (!Number.isFinite(before)) fail('prune needs a finite `before`')
  if (limit !== undefined && !isLimit(limit)) fail('`limit` is an integer from 1 to 1,000')
}

/** One page of `summaries` for `query`, ordered by `(updatedAt, id)`, or a rejection. */
export function page(summaries: readonly SummaryShape[], query: ListQueryShape) {
  const { limit, cursor, labels = {}, updatedBefore, updatedAfter, status } = query
  if (!isLimit(limit)) fail('`limit` is an integer from 1 to 1,000')
  for (const time of [updatedBefore, updatedAfter]) {
    if (time !== undefined && !Number.isFinite(time)) fail('a time filter is not finite')
  }
  // A cursor is `updatedAt:id`; the time must write back as it reads, for any finite clock.
  const [at = '', id] = cursor?.split(/:(.*)/s) ?? []
  const after = Number(at)
  if (cursor !== undefined && (id === undefined || !Number.isFinite(after) || `${after}` !== at)) {
    fail('the cursor was not issued by this store')
  }
  const sorted = summaries
    .filter((item) => Object.entries(labels).every(([key, value]) => item.labels[key] === value))
    .filter((item) => updatedBefore === undefined || item.updatedAt < updatedBefore)
    .filter((item) => updatedAfter === undefined || item.updatedAt >= updatedAfter)
    .filter((item) => status === undefined || (item.status && status.includes(item.status)))
    .sort((a, b) => a.updatedAt - b.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .filter(
      (item) =>
        id === undefined || item.updatedAt > after || (item.updatedAt === after && item.id > id),
    )
  const items = sorted.slice(0, limit)
  const last = items.at(-1)
  return sorted.length > limit && last
    ? { items, cursor: `${last.updatedAt}:${last.id}` }
    : { items }
}

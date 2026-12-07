// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The shapes of managed stores (ADR 0017, sections 2 to 5), declared structurally: this package
// cannot import @lugos/governance, whose types are assignable to these and back (a type test
// there checks it). Also the paging and validation that memoryConversationStore uses.
import {
  type ApprovalRecord,
  type ApprovalUpdate,
  type ConversationExchange,
  type Elicitation,
  type Lease,
  LugosConfigError,
  type RunRecord,
  type RunWrite,
  type SerializedRunState,
  type StoredRun,
} from '@lugos/core'

/** A managed store method's scope: `tenant` partitions every method, absent included. */
export type ScopeShape = {
  readonly tenant?: string
  readonly labels?: Readonly<Record<string, string>>
}

/** One listed record. */
export type SummaryShape = {
  readonly id: string
  readonly updatedAt: number
  readonly labels: Readonly<Record<string, string>>
  readonly status?: RunRecord['status']
}

/** `list`'s query: an integer `limit` from 1 to 1,000, an opaque `cursor`, closed filters. */
export type ListQueryShape = {
  readonly limit: number
  readonly cursor?: string
  readonly labels?: Readonly<Record<string, string>>
  readonly updatedBefore?: number
  readonly updatedAfter?: number
  readonly status?: readonly RunRecord['status'][]
}

/** `prune`'s query: records last written before a finite `before`. */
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

/** A managed run store, with `State` the type of its state slot. */
export interface ManagedRunStoreShape<State = SerializedRunState> extends LifecycleShape {
  readonly kind: 'run'
  create(
    record: Omit<RunRecord, 'state'> & { readonly state: State },
    scope?: ScopeShape,
  ): Promise<{ readonly kind: 'ok' | 'conflict' }>
  load(
    runId: string,
    scope?: ScopeShape,
  ): Promise<(Omit<RunRecord, 'state'> & { readonly state: State }) | undefined>
  acquire(
    runId: string,
    version: number,
    lease: Omit<Lease, 'version'>,
    now: number,
    scope?: ScopeShape,
  ): Promise<
    | {
        readonly kind: 'ok' | 'conflict'
        readonly record: Omit<RunRecord, 'state'> & { readonly state: State }
      }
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
  loadRun(
    runId: string,
    scope?: ScopeShape,
  ): Promise<(Omit<StoredRun, 'state'> & { readonly state: State }) | undefined>
  claimRun(
    runId: string,
    version: number,
    scope?: ScopeShape,
  ): Promise<
    | {
        readonly kind: 'ok' | 'conflict'
        readonly run: Omit<StoredRun, 'state'> & { readonly state: State }
      }
    | { readonly kind: 'missing' }
  >
  put(
    record: Omit<ApprovalRecord, 'elicitation'> & { readonly elicitation?: Ask },
    scope?: ScopeShape,
  ): Promise<{
    readonly kind: 'ok' | 'conflict'
    readonly record: Omit<ApprovalRecord, 'elicitation'> & { readonly elicitation?: Ask }
  }>
  get(
    requestId: string,
    scope?: ScopeShape,
  ): Promise<(Omit<ApprovalRecord, 'elicitation'> & { readonly elicitation?: Ask }) | undefined>
  answer(
    requestId: string,
    version: number,
    update: ApprovalUpdate,
    scope?: ScopeShape,
  ): Promise<
    | {
        readonly kind: 'ok' | 'conflict'
        readonly record: Omit<ApprovalRecord, 'elicitation'> & { readonly elicitation?: Ask }
      }
    | { readonly kind: 'missing' }
  >
  pendingFor(
    query: { readonly assignee?: string },
    scope?: ScopeShape,
  ): Promise<readonly (Omit<ApprovalRecord, 'elicitation'> & { readonly elicitation?: Ask })[]>
  forRun(
    runId: string,
    scope?: ScopeShape,
  ): Promise<readonly (Omit<ApprovalRecord, 'elicitation'> & { readonly elicitation?: Ask })[]>
}

/** A managed conversation store. */
export interface ManagedConversationStoreShape extends LifecycleShape {
  readonly kind: 'conversation'
  load(
    conversationId: string,
    query: { readonly last: number },
    scope?: ScopeShape,
  ): Promise<readonly ConversationExchange[]>
  append(conversationId: string, exchange: ConversationExchange, scope?: ScopeShape): Promise<void>
}

const fail = (what: string): never => {
  throw new LugosConfigError(`memoryConversationStore: ${what}`)
}
const isLimit = (limit: number) => Number.isInteger(limit) && limit >= 1 && limit <= 1_000

/** The partition key of a scope; the empty tenant is refused. */
export function tenantOf(scope: ScopeShape | undefined): string {
  if (scope?.tenant === '') fail('the tenant is the empty string')
  return scope?.tenant === undefined ? '' : `t:${scope.tenant}`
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
  const [at = '', key] = cursor?.split(/:(.*)/s) ?? []
  const after = Number(at)
  if (cursor !== undefined && (key === undefined || !Number.isFinite(after) || `${after}` !== at)) {
    fail('the cursor was not issued by this store')
  }
  const sorted = summaries
    .filter((item) => Object.entries(labels).every(([key, value]) => item.labels[key] === value))
    .filter((item) => updatedBefore === undefined || item.updatedAt < updatedBefore)
    .filter((item) => updatedAfter === undefined || item.updatedAt >= updatedAfter)
    .filter((item) => status === undefined || (item.status && status.includes(item.status)))
    .sort((a, b) => a.updatedAt - b.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .filter(
      ({ updatedAt, id }) =>
        key === undefined || updatedAt > after || (updatedAt === after && id > key),
    )
  const items = sorted.slice(0, limit)
  const last = items.at(-1)
  return sorted.length > limit && last
    ? { items, cursor: `${last.updatedAt}:${last.id}` }
    : { items }
}

// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Managed stores (ADR 0017, sections 2 to 4): adapters of the core store ports that also delete,
// prune and list their records, under an optional tenant scope. They extend the core ports from
// outside the core, so a managed store goes wherever a store goes today.
import type {
  ApprovalUpdate,
  ConversationExchange,
  Elicitation,
  Lease,
  SerializedRunState,
} from '@lugos/core'
import type {
  ApprovalRecordOf,
  ApprovalWriteOf,
  ListPage,
  ListQuery,
  PruneQuery,
  RunClaimOf,
  RunRecordOf,
  RunWriteOf,
  Scope,
  StoredRunOf,
} from '../domain/stores.ts'

/** The lifecycle methods every managed store adds to its core port. */
export interface Lifecycle {
  delete(id: string, scope?: Scope): Promise<{ readonly kind: 'ok' | 'missing' }>
  prune(query: PruneQuery, scope?: Scope): Promise<{ readonly deleted: readonly string[] }>
  list(query: ListQuery, scope?: Scope): Promise<ListPage>
}

/**
 * A run store that also deletes, prunes and lists. With its default type argument it is
 * assignable to the core's `RunStore`; with `JsonValue` it can hold sealed states.
 */
export interface ManagedRunStore<State = SerializedRunState> extends Lifecycle {
  readonly kind: 'run'
  create(record: RunRecordOf<State>, scope?: Scope): Promise<{ readonly kind: 'ok' | 'conflict' }>
  load(runId: string, scope?: Scope): Promise<RunRecordOf<State> | undefined>
  acquire(
    runId: string,
    version: number,
    lease: Omit<Lease, 'version'>,
    now: number,
    scope?: Scope,
  ): Promise<
    | { readonly kind: 'ok' | 'conflict'; readonly record: RunRecordOf<State> }
    | { readonly kind: 'missing' }
  >
  write(
    runId: string,
    lease: Omit<Lease, 'expiresAt'>,
    update: RunWriteOf<State>,
    scope?: Scope,
  ): Promise<{ readonly kind: 'ok' | 'lost' }>
}

/**
 * An approval store that also deletes, prunes and lists, by run id: a unit is a run's stored run
 * and every approval record of that run. Assignable to the core's `ApprovalStore` with its
 * default type arguments.
 */
export interface ManagedApprovalStore<State = SerializedRunState, Ask = Elicitation>
  extends Lifecycle {
  readonly kind: 'approval'
  saveRun(runId: string, state: State, scope?: Scope): Promise<void>
  loadRun(runId: string, scope?: Scope): Promise<StoredRunOf<State> | undefined>
  claimRun(runId: string, version: number, scope?: Scope): Promise<RunClaimOf<State>>
  put(record: ApprovalRecordOf<Ask>, scope?: Scope): Promise<ApprovalWriteOf<Ask>>
  get(requestId: string, scope?: Scope): Promise<ApprovalRecordOf<Ask> | undefined>
  answer(
    requestId: string,
    version: number,
    update: ApprovalUpdate,
    scope?: Scope,
  ): Promise<ApprovalWriteOf<Ask> | { readonly kind: 'missing' }>
  pendingFor(
    query: { readonly assignee?: string },
    scope?: Scope,
  ): Promise<readonly ApprovalRecordOf<Ask>[]>
  forRun(runId: string, scope?: Scope): Promise<readonly ApprovalRecordOf<Ask>[]>
}

/** A conversation store that also deletes, prunes and lists, by conversation. */
export interface ManagedConversationStore extends Lifecycle {
  readonly kind: 'conversation'
  load(
    conversationId: string,
    query: { readonly last: number },
    scope?: Scope,
  ): Promise<readonly ConversationExchange[]>
  append(conversationId: string, exchange: ConversationExchange, scope?: Scope): Promise<void>
}

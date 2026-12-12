// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// domain/audit.d.ts
import type { AgentEvent, ApprovalRecord, Approvals, AuthorizationRef, Effect, HookName, PartyRef, RunParties, SerializedRunState } from '@lugos/core';
/**
 * One audit entry, absent fields omitted: strings, numbers and booleans, and the references of
 * the parties, which no option hides. They are personal data when a subject names a person.
 */
export type AuditEntry = {
    readonly type: 'run.started' | 'approval.applied' | 'hook.decision' | 'approval.raised' | 'run.ended' | 'approval.requested' | 'approval.answered' | 'run.claimed' | 'resume.refused' | 'run.released' | 'store.deleted' | 'store.pruned';
    /** The wrapper's clock, in milliseconds. */
    readonly at: number;
    /** Who: the wrapper's actor, the answering actor or the asker. */
    readonly actor?: string;
    readonly tenant?: string;
    /** The agent that acts and the user it acts for, when the run's save port has them. */
    readonly parties?: RunParties;
    /** Who answered, and the reference of the grant: on `approval.answered` and `approval.applied`. */
    readonly approver?: PartyRef;
    readonly authorization?: AuthorizationRef;
    readonly agent?: string;
    readonly runId?: string;
    readonly requestId?: string;
    readonly callId?: string;
    readonly toolName?: string;
    readonly effect?: Effect;
    /** `hook.decision` only. */
    readonly hook?: HookName;
    readonly store?: 'run' | 'approval' | 'conversation';
    /** The record a store entry is about. */
    readonly id?: string;
    /** What happened: an answer status, a refusal, a decision kind, a stop reason, `error`, `ok`. */
    readonly outcome?: string;
    /**
     * A reason code: an error code, a not-ready reason, `decline` or `cancel`, `outcome_unknown`,
     * `lapsed`.
     */
    readonly code?: string;
    readonly resumed?: boolean;
    readonly count?: number;
    readonly before?: number;
    /** Free text, only with `content: 'entry'`. */
    readonly reason?: string;
};
/** What an entry says before the wrapper adds its time, actor and tenant. */
export type AuditFields = Omit<AuditEntry, 'at'>;
/** A free-text reason, kept only when the caller asked for content in entries. */
export declare const reasonOf: (content: boolean, text: string | undefined) => {
    reason: string;
} | {
    reason?: never;
};
/** The references an answer came with. */
export declare const answerRefs: ({ approver, authorization, }: Pick<ApprovalRecord, 'approver' | 'authorization'>) => {
    approver?: PartyRef;
    authorization?: AuthorizationRef;
};
/** The ids and the effect of an approval record. */
export declare const recordIds: ({ runId, requestId, callId, toolName, effect }: ApprovalRecord) => {
    runId: string;
    requestId: string;
    callId?: string;
    toolName?: string;
    effect?: Effect;
};
/**
 * The entry an event of `run` gives, or none. A resumed run's `run.started` gives none: its
 * entries were written before its first pull (`resumeEntries`).
 */
export declare function eventEntry(event: AgentEvent, run: Pick<AuditFields, 'agent' | 'parties'> & {
    readonly runId: string;
}, content: boolean, resumed: boolean): AuditFields | undefined;
/** The entries of a resume: its start, then each request of `state` with the answer applied. */
export declare function resumeEntries(state: SerializedRunState, approvals: Approvals, content: boolean, parties?: RunParties): AuditFields[];
// domain/keys.d.ts
/** A sealed value: the key id in clear, the IV and the ciphertext with its tag in base64url. */
export type Envelope = {
    readonly v: 1;
    readonly kid: string;
    readonly iv: string;
    readonly ct: string;
};
/** The envelope `sealed` holds, as an object or as its JSON text; undefined for anything else. */
export declare function envelopeOf(sealed: unknown): Envelope | undefined;
// domain/stores.d.ts
import type { ApprovalRecord, RunRecord, RunWrite, StoredRun } from '@lugos/core';
/** The caller's metadata on a record: string keys and values, never read by lugos. */
export type RecordLabels = Readonly<Record<string, string>>;
/**
 * Where a managed store method acts. `tenant` partitions every method: an absent tenant is its
 * own partition, never a wildcard. `labels` are written on the records a call creates.
 */
export type Scope = {
    readonly tenant?: string;
    readonly labels?: RecordLabels;
};
/** A page request of `list`: closed filters on clear fields, ordered by `(updatedAt, id)`. */
export type ListQuery = {
    /** An integer from 1 to 1,000. */
    readonly limit: number;
    /** Opaque, from the previous page. */
    readonly cursor?: string;
    /** Every given label equal. */
    readonly labels?: RecordLabels;
    /** `updatedAt` < this. */
    readonly updatedBefore?: number;
    /** `updatedAt` ≥ this. */
    readonly updatedAfter?: number;
    /** Run stores only. */
    readonly status?: readonly RunRecord['status'][];
};
/** One listed record: never its state, inputs or outputs. */
export type StoreSummary = {
    readonly id: string;
    /** The time of the record's last write, from the adapter's clock. */
    readonly updatedAt: number;
    readonly labels: RecordLabels;
    /** Run stores only. */
    readonly status?: RunRecord['status'];
};
/** A page of summaries; `cursor` is absent on the last page. */
export type ListPage = {
    readonly items: readonly StoreSummary[];
    readonly cursor?: string;
};
/** Which records `prune` deletes: those last written before `before`. */
export type PruneQuery = {
    /** Finite: compared with the times of the adapter's clock. */
    readonly before: number;
    /** An integer from 1 to 1,000: the most records one call deletes. */
    readonly limit?: number;
    /** Run stores only; default `['ended']`. A `running` record is never pruned. */
    readonly status?: readonly ('ended' | 'interrupted')[];
};
/** `RunRecord` with a state slot of type `State`. */
export type RunRecordOf<State> = Omit<RunRecord, 'state'> & {
    readonly state: State;
};
/** `RunWrite` with a state slot of type `State`. */
export type RunWriteOf<State> = Omit<RunWrite, 'state'> & {
    readonly state?: State;
};
/** `StoredRun` with a state slot of type `State`. */
export type StoredRunOf<State> = Omit<StoredRun, 'state'> & {
    readonly state: State;
};
/** The outcome of `claimRun` over `StoredRunOf<State>`. */
export type RunClaimOf<State> = {
    readonly kind: 'ok' | 'conflict';
    readonly run: StoredRunOf<State>;
} | {
    readonly kind: 'missing';
};
/** `ApprovalRecord` with an elicitation slot of type `Ask`. */
export type ApprovalRecordOf<Ask> = Omit<ApprovalRecord, 'elicitation'> & {
    readonly elicitation?: Ask;
};
/** The outcome of `put` or `answer` over `ApprovalRecordOf<Ask>`. */
export type ApprovalWriteOf<Ask> = {
    readonly kind: 'ok' | 'conflict';
    readonly record: ApprovalRecordOf<Ask>;
};
// index.d.ts
export type { AuditEntry } from './domain/audit.ts';
export type { Envelope } from './domain/keys.ts';
export type { ApprovalRecordOf, ApprovalWriteOf, ListPage, ListQuery, PruneQuery, RecordLabels, RunClaimOf, RunRecordOf, RunWriteOf, Scope, StoredRunOf, StoreSummary, } from './domain/stores.ts';
export type { AuditOptions, AuditSink } from './runtime/audit.ts';
export { auditedAgent } from './runtime/audited-agent.ts';
export { auditedDesk } from './runtime/audited-desk.ts';
export { audited } from './runtime/audited-store.ts';
export { type EncryptOptions, encrypted } from './runtime/encrypted.ts';
export { type ForgetStores, type Forgotten, forget } from './runtime/forget.ts';
export type { KeyRing } from './runtime/keys.ts';
export type { Lifecycle, ManagedApprovalStore, ManagedConversationStore, ManagedRunStore, } from './runtime/managed.ts';
export { type ApprovalStoreView, type ConversationStoreView, type RunStoreView, type ScopedLifecycle, scoped, } from './runtime/scoped.ts';
// runtime/audit.d.ts
import { type Clock, LugosError } from '@lugos/core';
import type { AuditEntry } from '../domain/audit.ts';
/** Receives each entry; awaited, and a failure is fail-closed (`audit_failed`). */
export type AuditSink = (entry: AuditEntry) => void | Promise<void>;
/** The options of the audit wrappers. */
export type AuditOptions = {
    readonly sink: AuditSink;
    /** The time of each entry, `at`: required, as no file of this package reads the time. */
    readonly clock: Clock;
    /** Who starts or resumes the runs, deletes or prunes: build the wrapper per request. */
    readonly actor?: string;
    readonly tenant?: string;
    /** `'entry'` adds free-text reasons, which are content; default `'none'`. */
    readonly content?: 'none' | 'entry';
};
/** `audit_failed`, whose `cause` is the sink's error. */
export declare function auditFailed(cause: unknown): LugosError;
/**
 * Gives the sink `fields` with the time, the wrapper's actor and the tenant of `scope` (default
 * the wrapper's options; an absent tenant names none), and awaits it; a sink failure rejects
 * with `audit_failed`.
 */
export declare function send(options: AuditOptions, fields: Omit<AuditEntry, 'at'>, { tenant }?: {
    readonly tenant?: string;
}): Promise<void>;
// runtime/audited-agent.d.ts
import { type Agent } from '@lugos/core';
import { type AuditOptions } from './audit.ts';
/**
 * An agent whose runs give audit entries. A resume's `run.started` and `approval.applied` entries
 * are written before its first pull; a new run's `run.started` when its event arrives; then
 * `hook.decision`, `approval.raised` and `run.ended`. Each entry is accepted before its event is
 * yielded and before the next pull.
 */
export declare function auditedAgent<Context, Output>(agent: Agent<Context, Output>, options: AuditOptions): Agent<Context, Output>;
// runtime/audited-desk.d.ts
import type { ApprovalDesk, DurableDesk } from '@lugos/hitl';
import { type AuditOptions } from './audit.ts';
/**
 * `desk`, auditing each request it records (`approval.requested`, the asker as actor), each
 * answer it receives (`approval.answered`, the answering actor), each claim (`run.claimed`) or
 * refusal (`resume.refused`) of `resumeOptions`, and each `release`. A durable desk stays durable.
 * When the sink refuses `run.claimed`, the claim is released and `resumeOptions` rejects with
 * `audit_failed`; the other methods reject with it after their operation took effect.
 */
export declare function auditedDesk(desk: DurableDesk, options: AuditOptions): DurableDesk;
export declare function auditedDesk(desk: ApprovalDesk, options: AuditOptions): ApprovalDesk;
// runtime/audited-store.d.ts
import { type AuditOptions } from './audit.ts';
import type { ManagedApprovalStore, ManagedConversationStore, ManagedRunStore } from './managed.ts';
/**
 * `store`, whose `delete` gives a `store.deleted` entry and whose `prune` a `store.pruned` entry,
 * with the tenant of the call's scope, once the operation is done: none for an unscoped call,
 * whatever `options.tenant` says, since an absent tenant is its own partition. A sink failure
 * then rejects with `audit_failed`: the deletion stands.
 */
export declare function audited(store: ManagedRunStore, options: AuditOptions): ManagedRunStore;
export declare function audited(store: ManagedApprovalStore, options: AuditOptions): ManagedApprovalStore;
export declare function audited(store: ManagedConversationStore, options: AuditOptions): ManagedConversationStore;
// runtime/cipher.d.ts
import { type Envelope } from '../domain/keys.ts';
import type { Scope } from '../domain/stores.ts';
import type { KeyRing } from './keys.ts';
/** Where a sealed value belongs: its store kind, record id and field. */
export type Place = {
    readonly kind: 'run' | 'approval' | 'conversation';
    readonly id: string;
    readonly field: string;
};
/** Seals the JSON of `value` with the ring's current key for `scope`, bound to `place`. */
export declare function seal(value: unknown, keys: KeyRing, scope: Scope | undefined, place: Place): Promise<Envelope>;
/**
 * The JSON text sealed in `sealed`, an envelope or its JSON text, once authenticated against
 * `place`. Rejects with `store_key_unavailable` when the ring has no key for its id, and with
 * `store_decrypt_failed` for anything that does not open: never a plaintext.
 */
export declare function open(sealed: unknown, keys: KeyRing, scope: Scope | undefined, place: Place): Promise<string>;
// runtime/encrypted.d.ts
import type { JsonValue } from '@lugos/core';
import type { KeyRing } from './keys.ts';
import type { ManagedApprovalStore, ManagedConversationStore, ManagedRunStore } from './managed.ts';
/** The caller's key ring, read at every operation. */
export type EncryptOptions = {
    readonly keys: KeyRing;
};
/** A wrapper of `store` whose state and ask slots hold sealed values; see `EncryptOptions`. */
export declare function encrypted(store: ManagedRunStore<JsonValue>, options: EncryptOptions): ManagedRunStore;
export declare function encrypted(store: ManagedApprovalStore<JsonValue, JsonValue>, options: EncryptOptions): ManagedApprovalStore;
export declare function encrypted(store: ManagedConversationStore, options: EncryptOptions): ManagedConversationStore;
// runtime/forget.d.ts
import type { RecordLabels, Scope } from '../domain/stores.ts';
import type { Lifecycle } from './managed.ts';
/** The managed stores `forget` deletes from; each is optional. */
export type ForgetStores = {
    readonly runs?: Lifecycle;
    readonly approvals?: Lifecycle;
    readonly conversations?: Lifecycle;
};
/** The ids `forget` deleted, per kind. */
export type Forgotten = {
    readonly runs: readonly string[];
    readonly approvals: readonly string[];
    readonly conversations: readonly string[];
};
/**
 * Deletes every record of `stores` whose labels include `labels`, under `scope`: runs first,
 * then approvals, then conversations. Empty `labels` reject with `LugosConfigError`, so that a
 * forgotten argument never erases a tenant. It is not atomic with runs in flight.
 */
export declare function forget(stores: ForgetStores, { labels, scope }: {
    readonly labels: RecordLabels;
    readonly scope?: Scope;
}): Promise<Forgotten>;
// runtime/keys.d.ts
import type { Scope } from '../domain/stores.ts';
/**
 * The caller's keys. `current` gives the AES-GCM 256-bit key that seals, with its id; `byId` the
 * key that opens a value sealed under that id. Both receive the call's scope: choose keys by
 * tenant or by key id, never by record labels.
 */
export type KeyRing = {
    current(scope: Scope | undefined): {
        readonly id: string;
        readonly key: CryptoKey;
    } | Promise<{
        readonly id: string;
        readonly key: CryptoKey;
    }>;
    byId(id: string, scope: Scope | undefined): CryptoKey | undefined | Promise<CryptoKey | undefined>;
};
// runtime/managed.d.ts
import type { ApprovalUpdate, ConversationExchange, Elicitation, Lease, SerializedRunState } from '@lugos/core';
import type { ApprovalRecordOf, ApprovalWriteOf, ListPage, ListQuery, PruneQuery, RunClaimOf, RunRecordOf, RunWriteOf, Scope, StoredRunOf } from '../domain/stores.ts';
/** The lifecycle methods every managed store adds to its core port. */
export interface Lifecycle {
    delete(id: string, scope?: Scope): Promise<{
        readonly kind: 'ok' | 'missing';
    }>;
    prune(query: PruneQuery, scope?: Scope): Promise<{
        readonly deleted: readonly string[];
    }>;
    list(query: ListQuery, scope?: Scope): Promise<ListPage>;
}
/**
 * A run store that also deletes, prunes and lists. With its default type argument it is
 * assignable to the core's `RunStore`; with `JsonValue` it can hold sealed states.
 */
export interface ManagedRunStore<State = SerializedRunState> extends Lifecycle {
    readonly kind: 'run';
    create(record: RunRecordOf<State>, scope?: Scope): Promise<{
        readonly kind: 'ok' | 'conflict';
    }>;
    load(runId: string, scope?: Scope): Promise<RunRecordOf<State> | undefined>;
    acquire(runId: string, version: number, lease: Omit<Lease, 'version'>, now: number, scope?: Scope): Promise<{
        readonly kind: 'ok' | 'conflict';
        readonly record: RunRecordOf<State>;
    } | {
        readonly kind: 'missing';
    }>;
    write(runId: string, lease: Omit<Lease, 'expiresAt'>, update: RunWriteOf<State>, scope?: Scope): Promise<{
        readonly kind: 'ok' | 'lost';
    }>;
}
/**
 * An approval store that also deletes, prunes and lists, by run id: a unit is a run's stored run
 * and every approval record of that run. Assignable to the core's `ApprovalStore` with its
 * default type arguments.
 */
export interface ManagedApprovalStore<State = SerializedRunState, Ask = Elicitation> extends Lifecycle {
    readonly kind: 'approval';
    saveRun(runId: string, state: State, scope?: Scope): Promise<void>;
    loadRun(runId: string, scope?: Scope): Promise<StoredRunOf<State> | undefined>;
    claimRun(runId: string, version: number, scope?: Scope): Promise<RunClaimOf<State>>;
    put(record: ApprovalRecordOf<Ask>, scope?: Scope): Promise<ApprovalWriteOf<Ask>>;
    get(requestId: string, scope?: Scope): Promise<ApprovalRecordOf<Ask> | undefined>;
    answer(requestId: string, version: number, update: ApprovalUpdate, scope?: Scope): Promise<ApprovalWriteOf<Ask> | {
        readonly kind: 'missing';
    }>;
    pendingFor(query: {
        readonly assignee?: string;
    }, scope?: Scope): Promise<readonly ApprovalRecordOf<Ask>[]>;
    forRun(runId: string, scope?: Scope): Promise<readonly ApprovalRecordOf<Ask>[]>;
}
/** A conversation store that also deletes, prunes and lists, by conversation. */
export interface ManagedConversationStore extends Lifecycle {
    readonly kind: 'conversation';
    load(conversationId: string, query: {
        readonly last: number;
    }, scope?: Scope): Promise<readonly ConversationExchange[]>;
    append(conversationId: string, exchange: ConversationExchange, scope?: Scope): Promise<void>;
}
// runtime/scoped.d.ts
import type { ApprovalStore, ConversationStore, RunStore } from '@lugos/core';
import type { ListPage, ListQuery, PruneQuery, Scope } from '../domain/stores.ts';
import type { ManagedApprovalStore, ManagedConversationStore, ManagedRunStore } from './managed.ts';
/** The lifecycle methods of a view: those of its store, under the view's scope. */
export interface ScopedLifecycle {
    delete(id: string): Promise<{
        readonly kind: 'ok' | 'missing';
    }>;
    prune(query: PruneQuery): Promise<{
        readonly deleted: readonly string[];
    }>;
    list(query: ListQuery): Promise<ListPage>;
}
/** A run store bound to one scope: it goes wherever a `RunStore` goes. */
export type RunStoreView = RunStore & ScopedLifecycle;
/** An approval store bound to one scope: it goes wherever an `ApprovalStore` goes. */
export type ApprovalStoreView = ApprovalStore & ScopedLifecycle;
/** A conversation store bound to one scope: it goes wherever a `ConversationStore` goes. */
export type ConversationStoreView = ConversationStore & ScopedLifecycle;
/**
 * A view of `store` bound to `scope`: each method forwards to the store, as a method of the
 * store, with `scope` last. Build one per request, where the tenant and the subject are known.
 */
export declare function scoped(store: ManagedRunStore, scope: Scope): RunStoreView;
export declare function scoped(store: ManagedApprovalStore, scope: Scope): ApprovalStoreView;
export declare function scoped(store: ManagedConversationStore, scope: Scope): ConversationStoreView;

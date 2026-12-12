// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// domain/elicitation.d.ts
import type { Elicitation, JsonSchema } from '@lugos/core';
export type Parsed<T> = {
    readonly value: T;
} | {
    readonly issues: readonly string[];
};
/** The `ask` tool's input: MCP's `ElicitRequestFormParams`, and no other key. */
export declare function parseAsk(input: unknown): Parsed<Elicitation>;
/**
 * The issues of an answer's `content` against a form's `requestedSchema`; none when it fits.
 * `content` holds only the form's properties, every required one, each value of its schema's
 * type with no coercion. String lengths count code points; `format` is not checked.
 */
export declare function checkElicitation(schema: JsonSchema, content: unknown): readonly string[];
// domain/requests.d.ts
import type { AgentEvent, ApprovalAnswer, ApprovalRecord, ApprovalRequest, Approvals, ApprovalUpdate, AuthorizationRef, PartyRef, SerializedRunState } from '@lugos/core';
/** An `interrupt` event: an approval request and the state to resume from. */
export type InterruptEvent = Extract<AgentEvent, {
    readonly type: 'interrupt';
}>;
/**
 * Who may answer the requests of an interrupt, and how long they stay answerable. An elicitation
 * request is assigned to its `asker` alone, the user it asks; recording one needs `asker`, unless
 * the request is `held`, so already answered.
 */
export type RecordOptions = {
    readonly assignees: readonly string[];
    /** Milliseconds from the time of `record`; a request expires once `expiresAt` is reached. */
    readonly ttlMs: number;
    readonly asker?: string;
};
/**
 * A human's answer, with the actor recorded as `answeredBy`; `approver` and `authorization` are
 * stored as given, so they hold references, never tokens. Only the desk sets `lapsed`.
 */
export type AnswerInput = ApprovalAnswer & {
    readonly actor: string;
};
/** The `interrupt` events among one event or a run's events; they must share one run. */
export declare function interruptsOf(events: AgentEvent | readonly AgentEvent[]): InterruptEvent[];
/** One pending record per interrupt, created at `now`, with the request's effect and reason. */
export declare function newRecords(interrupts: readonly InterruptEvent[], { assignees, ttlMs, asker }: RecordOptions, now: number): ApprovalRecord[];
/** The record as read at `now`: a pending request past its `expiresAt` reads as `expired`. */
export declare function readAt(record: ApprovalRecord, now: number): ApprovalRecord;
/**
 * What an answer does to a record read at `now`: write an update, or return an outcome. An
 * elicitation answered by anyone but its assignees is `forbidden`; an answer that does not fit
 * its request (see `fits`), that gives a pending one an authorization already past, or that holds a
 * signed token is `invalid`. A repeated answer keeps the references of the first one, and may come
 * after their end: a held run resumes with it.
 */
export declare function decideAnswer(record: ApprovalRecord, input: AnswerInput, now: number): {
    readonly kind: 'write';
    readonly update: ApprovalUpdate;
} | {
    readonly kind: 'ok' | 'conflict' | 'expired';
    readonly record: ApprovalRecord;
} | {
    readonly kind: 'invalid' | 'forbidden';
};
/**
 * Whether a reference holds a signed token (a compact JWS or JWE): three parts or more, the first
 * one a JSON object with an `alg`, in base64url, padded or not, whatever text comes before it. An
 * opaque token has no shape and a header may be longer than the 2,048 characters read, the bound
 * that keeps the check linear, so this helps and proves nothing.
 */
export declare function holdsToken(refs: readonly (PartyRef | AuthorizationRef | undefined)[]): boolean;
/**
 * Whether a resume for `agent` may read the stored run state: always when no agent is named,
 * else only the state that agent recorded. Any other agent reads it as missing.
 */
export declare function resumableBy(state: SerializedRunState, agent: string | undefined): boolean;
/** Each request's stored record, or undefined when it has none or one of another run or call. */
export declare function recordsFor(runId: string, requests: readonly ApprovalRequest[], stored: readonly (ApprovalRecord | undefined)[]): (ApprovalRecord | undefined)[];
/**
 * The answers a run resumes with, or the records still pending, from `recordsFor`'s records. A
 * request without a record, or with an expired one, resumes as denied; an approval whose
 * authorization is past at `now` says so, and the run asks again.
 */
export declare function answersFor(requests: readonly ApprovalRequest[], records: readonly (ApprovalRecord | undefined)[], now: number): {
    readonly pending: readonly ApprovalRecord[];
} | {
    readonly approvals: Approvals;
};
/** Deep equality of JSON data, whatever the key order. */
export declare function sameJson(a: unknown, b: unknown): boolean;
// domain/task-status.d.ts
import type { JsonValue, RunRecord, SerializableError, StopReason } from '@lugos/core';
/** The stop reason of a finished run: an interrupted run is not finished. */
export type FinishedStopReason = Exclude<StopReason, 'interrupted'>;
/** A run's status, derived from its record and the time by `runStatus`. JSON-safe. */
export type RunStatus = {
    readonly kind: 'running' | 'stranded' | 'interrupted';
} | {
    readonly kind: 'finished';
    readonly stopReason: FinishedStopReason;
    readonly output?: JsonValue;
} | {
    readonly kind: 'failed';
    readonly error: SerializableError;
};
/** MCP Tasks' `TaskStatus` (extension `io.modelcontextprotocol/tasks`, 2026-07-28). */
export type McpTaskStatus = 'working' | 'input_required' | 'completed' | 'cancelled' | 'failed';
/** A2A 1.0.1's `TaskState`, in its JSON form (the enum name). */
export type A2aTaskState = 'TASK_STATE_UNSPECIFIED' | 'TASK_STATE_SUBMITTED' | 'TASK_STATE_WORKING' | 'TASK_STATE_COMPLETED' | 'TASK_STATE_FAILED' | 'TASK_STATE_CANCELED' | 'TASK_STATE_INPUT_REQUIRED' | 'TASK_STATE_REJECTED' | 'TASK_STATE_AUTH_REQUIRED';
/**
 * The status of a run as its record reads at `now`: `running` while its lease is live, `stranded`
 * once the lease is absent or `expiresAt ≤ now`, `interrupted`, `finished` with the stop reason and
 * output of its `RunEnd`, or `failed` with its error. An interrupted run whose every request is
 * `held`, already answered, is `stranded`: it needs a resume and no human.
 */
export declare function runStatus(record: RunRecord, now: number): RunStatus;
/**
 * The MCP `TaskStatus` of a run status. An ended run is `completed`, its result carrying any
 * error, except an aborted one, `cancelled`; MCP's `failed` is for JSON-RPC errors and is never
 * produced.
 */
export declare function mcpTaskStatus(status: RunStatus): McpTaskStatus;
/**
 * The A2A `TaskState` of a run status. `TASK_STATE_UNSPECIFIED`, `TASK_STATE_SUBMITTED` and
 * `TASK_STATE_AUTH_REQUIRED` are never produced.
 */
export declare function a2aTaskState(status: RunStatus): A2aTaskState;
// index.d.ts
export type { Parsed } from './domain/elicitation.ts';
export { checkElicitation, parseAsk as parseElicitation } from './domain/elicitation.ts';
export type { AnswerInput, InterruptEvent, RecordOptions } from './domain/requests.ts';
export type { A2aTaskState, FinishedStopReason, McpTaskStatus, RunStatus, } from './domain/task-status.ts';
export { a2aTaskState, mcpTaskStatus, runStatus } from './domain/task-status.ts';
export type { AnswerOutcome, ApprovalDesk, DeskOptions, DurableDesk, DurableReadiness, DurableRuns, ResumeReadiness, } from './runtime/approvals.ts';
export { createApprovals } from './runtime/approvals.ts';
export { askTool } from './runtime/ask-tool.ts';
export type { ApprovalRecordOf, LabelsShape, LifecycleShape, ListQueryShape, ManagedApprovalStoreShape, ManagedRunStoreShape, PruneQueryShape, RunRecordOf, ScopeShape, StoredRunOf, SummaryShape, } from './runtime/managed.ts';
export { memoryRunStore } from './runtime/memory-run-store.ts';
export type { ManagedMemoryApprovalStore, MemoryApprovalStore, MemoryApprovalStoreJSON, } from './runtime/memory-store.ts';
export { memoryApprovalStore } from './runtime/memory-store.ts';
// runtime/approvals.d.ts
import type { AgentEvent, ApprovalRecord, ApprovalStore, Approvals, ApprovalWrite, Clock, IdGen, RunEnd, RunParties, RunStore, SavePort, SerializedRunState } from '@lugos/core';
import { type AnswerInput, type InterruptEvent, type RecordOptions } from '../domain/requests.ts';
/**
 * The outcome of `answer`: `conflict` and `expired` carry the record as read. `invalid` and
 * `forbidden` wrote nothing.
 */
export type AnswerOutcome = {
    readonly kind: 'ok' | 'conflict' | 'expired';
    readonly record: ApprovalRecord;
} | {
    readonly kind: 'missing' | 'invalid' | 'forbidden';
};
/**
 * What `resumeOptions` returns; `ready: true` means this caller claimed the run, at `version`,
 * which `release` takes. A desk with `runs` also gives `durable`, the save port of the resumed
 * run, and the reasons `unrecorded` (the interrupt events of a run whose requests have no
 * approval record yet) and `ended` (the run's stored end).
 */
export type ResumeReadiness = {
    readonly ready: true;
    readonly resume: SerializedRunState;
    readonly approvals: Approvals;
    readonly version: number;
    readonly durable?: SavePort;
} | {
    readonly ready: false;
    readonly pending: readonly ApprovalRecord[];
} | {
    readonly ready: false;
    readonly reason: 'claimed' | 'missing';
} | {
    readonly ready: false;
    readonly reason: 'unrecorded';
    readonly requests: readonly InterruptEvent[];
} | {
    readonly ready: false;
    readonly reason: 'ended';
    readonly end: RunEnd;
};
/** What the `resumeOptions` of a desk with `runs` returns: a ready run has its `durable` port. */
export type DurableReadiness = (Extract<ResumeReadiness, {
    readonly ready: true;
}> & {
    readonly durable: SavePort;
}) | Exclude<ResumeReadiness, {
    readonly ready: true;
}>;
/** Where a desk keeps durable runs: a run store, the lease owners' ids and the lease length. */
export type DurableRuns = {
    readonly store: RunStore;
    readonly ids: IdGen;
    readonly leaseMs: number;
};
/** Records, answers, queues and resumes approval requests. Every time comes from `clock`. */
export interface ApprovalDesk {
    /**
     * Stores the requests of a run's `interrupt` events, pending, and the run's latest state once.
     * Returns one write per request: `conflict` when its `requestId` was already stored.
     */
    record(events: AgentEvent | readonly AgentEvent[], options: RecordOptions): Promise<readonly ApprovalWrite[]>;
    /** The record as read now, so an overdue pending request reads as `expired`. */
    get(requestId: string): Promise<ApprovalRecord | undefined>;
    /**
     * Answers a pending request; repeating the same answer returns the same record. An elicitation
     * is answered only by its asker, else `forbidden`, approved with `content` its form accepts
     * (stored with `action: 'accept'`) or denied, possibly with MCP's `action`. Other requests
     * take neither `content` nor `action`. An answer that does not fit is `invalid`.
     */
    answer(requestId: string, input: AnswerInput): Promise<AnswerOutcome>;
    /**
     * The options to resume the run with once every request of its latest state is answered. With
     * `agent`, a run that another agent recorded reads as `missing` and stays unclaimed.
     */
    resumeOptions(runId: string, options?: {
        readonly agent?: string;
    }): Promise<ResumeReadiness>;
    /**
     * Gives up a claim that `resumeOptions` took at `version` and whose run could not start: when
     * the run is still claimed at that version, saves its state again, unclaimed. The answers stay.
     */
    release(runId: string, version: number): Promise<void>;
    /** The name of the agent whose state the store holds for the run; undefined for none. */
    runAgent(runId: string): Promise<string | undefined>;
    /** The assignee's pending requests, by creation time; expired ones are left out. */
    queue(query: {
        readonly assignee: string;
    }): Promise<readonly ApprovalRecord[]>;
}
/** A desk created with `runs`: run state lives in its run store, under leases. */
export interface DurableDesk extends ApprovalDesk {
    /**
     * The save port of a new run, to pass as `durable` to `agent.run`; one port per run. The run
     * record keeps `parties`, references and never tokens: a signed token is refused.
     */
    durableRun(options?: {
        readonly parties?: RunParties | undefined;
    }): SavePort;
    resumeOptions(runId: string, options?: {
        readonly agent?: string;
    }): Promise<DurableReadiness>;
}
export type DeskOptions = {
    readonly store: ApprovalStore;
    readonly clock: Clock;
    readonly runs?: DurableRuns;
};
export declare function createApprovals(options: DeskOptions & {
    readonly runs: DurableRuns;
}): DurableDesk;
export declare function createApprovals(options: DeskOptions): ApprovalDesk;
// runtime/ask-tool.d.ts
import type { Elicitation, Tool } from '@lugos/core';
/**
 * A tool that asks the user a question: its input is MCP's form request `{ mode?: 'form',
 * message, requestedSchema }`, and a call always interrupts with that `elicitation`. Resumed
 * with an accepted answer, it returns MCP's `{ action: 'accept', content }`. Name `ask` by
 * default, effect `read`.
 */
export declare function askTool(options?: {
    readonly name?: string;
    readonly description?: string;
}): Tool<Elicitation>;
// runtime/managed.d.ts
import { type ApprovalRecord, type ApprovalUpdate, type Clock, type Elicitation, type Lease, type RunRecord, type RunWrite, type SerializedRunState, type StoredRun } from '@lugos/core';
/** A record's labels: the caller's string metadata, never read by lugos. */
export type LabelsShape = Readonly<Record<string, string>>;
/** A managed store method's scope: `tenant` partitions every method, absent included. */
export type ScopeShape = {
    readonly tenant?: string;
    readonly labels?: LabelsShape;
};
/** One listed unit. */
export type SummaryShape = {
    readonly id: string;
    readonly updatedAt: number;
    readonly labels: LabelsShape;
    readonly status?: RunRecord['status'];
};
/** `list`'s query: an integer `limit` from 1 to 1,000, an opaque `cursor`, closed filters. */
export type ListQueryShape = {
    readonly limit: number;
    readonly cursor?: string;
    readonly labels?: LabelsShape;
    readonly updatedBefore?: number;
    readonly updatedAfter?: number;
    readonly status?: readonly RunRecord['status'][];
};
/** `prune`'s query: units last written before a finite `before`. */
export type PruneQueryShape = {
    readonly before: number;
    readonly limit?: number;
    readonly status?: readonly ('ended' | 'interrupted')[];
};
/** The lifecycle methods of a managed store. */
export interface LifecycleShape {
    delete(id: string, scope?: ScopeShape): Promise<{
        readonly kind: 'ok' | 'missing';
    }>;
    prune(query: PruneQueryShape, scope?: ScopeShape): Promise<{
        readonly deleted: readonly string[];
    }>;
    list(query: ListQueryShape, scope?: ScopeShape): Promise<{
        readonly items: readonly SummaryShape[];
        readonly cursor?: string;
    }>;
}
/** `RunRecord` with a state of type `State`. */
export type RunRecordOf<State> = Omit<RunRecord, 'state'> & {
    readonly state: State;
};
/** `StoredRun` with a state of type `State`. */
export type StoredRunOf<State> = Omit<StoredRun, 'state'> & {
    readonly state: State;
};
/** `ApprovalRecord` with an elicitation of type `Ask`. */
export type ApprovalRecordOf<Ask> = Omit<ApprovalRecord, 'elicitation'> & {
    readonly elicitation?: Ask;
};
/** A managed run store, with `State` the type of its state slot. */
export interface ManagedRunStoreShape<State = SerializedRunState> extends LifecycleShape {
    readonly kind: 'run';
    create(record: RunRecordOf<State>, scope?: ScopeShape): Promise<{
        readonly kind: 'ok' | 'conflict';
    }>;
    load(runId: string, scope?: ScopeShape): Promise<RunRecordOf<State> | undefined>;
    acquire(runId: string, version: number, lease: Omit<Lease, 'version'>, now: number, scope?: ScopeShape): Promise<{
        readonly kind: 'ok' | 'conflict';
        readonly record: RunRecordOf<State>;
    } | {
        readonly kind: 'missing';
    }>;
    write(runId: string, lease: Omit<Lease, 'expiresAt'>, update: Omit<RunWrite, 'state'> & {
        readonly state?: State;
    }, scope?: ScopeShape): Promise<{
        readonly kind: 'ok' | 'lost';
    }>;
}
/** A managed approval store, with `State` and `Ask` the types of its state and ask slots. */
export interface ManagedApprovalStoreShape<State = SerializedRunState, Ask = Elicitation> extends LifecycleShape {
    readonly kind: 'approval';
    saveRun(runId: string, state: State, scope?: ScopeShape): Promise<void>;
    loadRun(runId: string, scope?: ScopeShape): Promise<StoredRunOf<State> | undefined>;
    claimRun(runId: string, version: number, scope?: ScopeShape): Promise<{
        readonly kind: 'ok' | 'conflict';
        readonly run: StoredRunOf<State>;
    } | {
        readonly kind: 'missing';
    }>;
    put(record: ApprovalRecordOf<Ask>, scope?: ScopeShape): Promise<{
        readonly kind: 'ok' | 'conflict';
        readonly record: ApprovalRecordOf<Ask>;
    }>;
    get(requestId: string, scope?: ScopeShape): Promise<ApprovalRecordOf<Ask> | undefined>;
    answer(requestId: string, version: number, update: ApprovalUpdate, scope?: ScopeShape): Promise<{
        readonly kind: 'ok' | 'conflict';
        readonly record: ApprovalRecordOf<Ask>;
    } | {
        readonly kind: 'missing';
    }>;
    pendingFor(query: {
        readonly assignee?: string;
    }, scope?: ScopeShape): Promise<readonly ApprovalRecordOf<Ask>[]>;
    forRun(runId: string, scope?: ScopeShape): Promise<readonly ApprovalRecordOf<Ask>[]>;
}
/** What a memory store keeps beside a value: its tenant, labels and last write time. */
export type Row<Value> = {
    readonly id: string;
    readonly value: Value;
    readonly tenant?: string;
    readonly labels: LabelsShape;
    readonly updatedAt: number;
};
/** Values by tenant and id, each stamped with `clock` on every write. */
export declare function table<Value>(clock: Clock, rows?: readonly Row<Value>[]): {
    get: (id: string, scope?: ScopeShape) => Value | undefined;
    set(id: string, value: Value, scope?: ScopeShape): void;
    delete: (id: string, scope?: ScopeShape) => boolean;
    /** The rows of the scope's tenant. */
    rows(scope?: ScopeShape): Row<Value>[];
    all: () => Row<Value>[];
};
/** Validates a prune query. */
export declare function checkPrune({ before, limit }: PruneQueryShape): void;
/** One page of `summaries` for `query`, ordered by `(updatedAt, id)`, or a rejection. */
export declare function page(summaries: readonly SummaryShape[], query: ListQueryShape): {
    items: SummaryShape[];
    cursor: string;
} | {
    cursor?: never;
    items: SummaryShape[];
};
// runtime/memory-run-store.d.ts
import type { Clock, RunStore, SerializedRunState } from '@lugos/core';
import { type ManagedRunStoreShape } from './managed.ts';
/**
 * Returns an empty in-memory `RunStore`, for tests and single-process applications. Each method
 * reads, decides and writes without awaiting, so concurrent writes never lose one another.
 * Given a `clock`, it is a managed store: each method takes an optional last scope whose tenant
 * is a partition of its own, every write stamps the record's `updatedAt` with `clock`, and
 * `delete`, `prune` and `list` act on records. `State` types the state slot.
 */
export declare function memoryRunStore(): RunStore;
export declare function memoryRunStore<State = SerializedRunState>(options: {
    readonly clock: Clock;
}): ManagedRunStoreShape<State>;
// runtime/memory-store.d.ts
import type { ApprovalStore, Clock, Elicitation, SerializedRunState } from '@lugos/core';
import { type ApprovalRecordOf, type LabelsShape, type ManagedApprovalStoreShape, type StoredRunOf } from './managed.ts';
/** The JSON form of a memory store, as `toJSON` returns it and `fromJSON` reads it. */
export type MemoryApprovalStoreJSON<State = SerializedRunState, Ask = Elicitation> = {
    readonly runs: readonly (StoredRunOf<State> & {
        readonly runId: string;
    } & {
        readonly tenant?: string;
        readonly labels?: LabelsShape;
        readonly updatedAt?: number;
    })[];
    readonly records: readonly (ApprovalRecordOf<Ask> & {
        readonly tenant?: string;
        readonly labels?: LabelsShape;
        readonly updatedAt?: number;
    })[];
};
/** An in-memory `ApprovalStore` that serializes to JSON. */
export type MemoryApprovalStore = ApprovalStore & {
    toJSON(): MemoryApprovalStoreJSON;
};
/** A managed in-memory approval store that serializes to JSON, tenants, labels and times included. */
export type ManagedMemoryApprovalStore<State = SerializedRunState, Ask = Elicitation> = ManagedApprovalStoreShape<State, Ask> & {
    toJSON(): MemoryApprovalStoreJSON<State, Ask>;
};
export declare const memoryApprovalStore: {
    (): MemoryApprovalStore;
    <State = SerializedRunState, Ask = Elicitation>(options: {
        readonly clock: Clock;
    }): ManagedMemoryApprovalStore<State, Ask>;
    fromJSON: {
        (json: MemoryApprovalStoreJSON): MemoryApprovalStore;
        <State = SerializedRunState, Ask = Elicitation>(json: MemoryApprovalStoreJSON<State, Ask>, options: {
            readonly clock: Clock;
        }): ManagedMemoryApprovalStore<State, Ask>;
    };
};
// runtime/save-port.d.ts
import type { Clock, JournalEntry, Lease, RunParties, RunStore, SavePort } from '@lugos/core';
/**
 * The port of a run held under `lease`: a new run's port (no `runId`) takes its run from its
 * created save, and stores `parties` beside its state; a resumed run's port refuses a created
 * save. A misused port answers `lost`.
 */
export declare function savePort(runs: {
    readonly store: RunStore;
    readonly leaseMs: number;
}, clock: Clock, lease: Omit<Lease, 'expiresAt'>, journal: readonly JournalEntry[], { runId, parties }: {
    readonly runId?: string;
    readonly parties?: RunParties | undefined;
}): SavePort;

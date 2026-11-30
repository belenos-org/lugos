// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// domain/elicitation.d.ts
import type { Elicitation, JsonSchema } from '@lugos/core';
type Parsed<T> = {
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
export {};
// domain/requests.d.ts
import type { AgentEvent, ApprovalAnswer, ApprovalRecord, ApprovalRequest, Approvals, ApprovalUpdate, SerializedRunState } from '@lugos/core';
/** An `interrupt` event: an approval request and the state to resume from. */
export type InterruptEvent = Extract<AgentEvent, {
    readonly type: 'interrupt';
}>;
/**
 * Who may answer the requests of an interrupt, and how long they stay answerable. An elicitation
 * request is assigned to its `asker` alone, the user it asks; recording one needs `asker`.
 */
export type RecordOptions = {
    readonly assignees: readonly string[];
    /** Milliseconds from the time of `record`; a request expires once `expiresAt` is reached. */
    readonly ttlMs: number;
    readonly asker?: string;
};
/** A human's answer, with the actor recorded as `answeredBy`. */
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
 * its request (see `fits`) is `invalid`.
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
 * Whether a resume for `agent` may read the stored run state: always when no agent is named,
 * else only the state that agent recorded. Any other agent reads it as missing.
 */
export declare function resumableBy(state: SerializedRunState, agent: string | undefined): boolean;
/**
 * The answers a run resumes with, or the records still pending. A request without a record, an
 * expired one, or one whose record belongs to another run or tool call, resumes as denied.
 */
export declare function answersFor(runId: string, requests: readonly ApprovalRequest[], stored: readonly (ApprovalRecord | undefined)[]): {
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
 * output of its `RunEnd`, or `failed` with its error.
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
export { checkElicitation } from './domain/elicitation.ts';
export type { AnswerInput, RecordOptions } from './domain/requests.ts';
export type { A2aTaskState, FinishedStopReason, McpTaskStatus, RunStatus, } from './domain/task-status.ts';
export { a2aTaskState, mcpTaskStatus, runStatus } from './domain/task-status.ts';
export type { AnswerOutcome, ApprovalDesk, ResumeReadiness } from './runtime/approvals.ts';
export { createApprovals } from './runtime/approvals.ts';
export { askTool } from './runtime/ask-tool.ts';
export type { MemoryApprovalStore, MemoryApprovalStoreJSON } from './runtime/memory-store.ts';
export { memoryApprovalStore } from './runtime/memory-store.ts';
// runtime/approvals.d.ts
import type { AgentEvent, ApprovalRecord, ApprovalStore, Approvals, ApprovalWrite, Clock, SerializedRunState } from '@lugos/core';
import { type AnswerInput, type RecordOptions } from '../domain/requests.ts';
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
 * which `release` takes.
 */
export type ResumeReadiness = {
    readonly ready: true;
    readonly resume: SerializedRunState;
    readonly approvals: Approvals;
    readonly version: number;
} | {
    readonly ready: false;
    readonly pending: readonly ApprovalRecord[];
} | {
    readonly ready: false;
    readonly reason: 'claimed' | 'missing';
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
export declare function createApprovals({ store, clock, }: {
    readonly store: ApprovalStore;
    readonly clock: Clock;
}): ApprovalDesk;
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
// runtime/memory-store.d.ts
import type { ApprovalRecord, ApprovalStore, StoredRun } from '@lugos/core';
/** The JSON form of a memory store, as `toJSON` returns it and `fromJSON` reads it. */
export type MemoryApprovalStoreJSON = {
    readonly runs: readonly (StoredRun & {
        readonly runId: string;
    })[];
    readonly records: readonly ApprovalRecord[];
};
/** An in-memory `ApprovalStore` that serializes to JSON. */
export type MemoryApprovalStore = ApprovalStore & {
    toJSON(): MemoryApprovalStoreJSON;
};
/**
 * Returns an empty in-memory `ApprovalStore`. `memoryApprovalStore.fromJSON(json)` returns one
 * holding what a store's `toJSON()` returned, for example after a `JSON.stringify` round trip.
 */
export declare const memoryApprovalStore: (() => MemoryApprovalStore) & {
    fromJSON(json: MemoryApprovalStoreJSON): MemoryApprovalStore;
};

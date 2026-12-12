// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// contracts.d.ts
import type { ModelPort, ModelRequest, ModelStreamPart } from '@lugos/core';
/** A fixed model call: the request to send, and a reply that satisfies every case. */
export type ModelPortScenario = {
    readonly name: 'text reply' | 'tool-call reply';
    /** The request without its signal: each case adds its own. */
    readonly request: Omit<ModelRequest, 'signal'>;
    /** What a scripted port answers, for example `fakeModel([scenario.reply])`. */
    readonly reply: readonly ModelStreamPart[];
};
/** One contract case: register `run` under `name` with any test runner. It rejects on failure. */
export type ContractCase = {
    readonly name: string;
    run(): Promise<void>;
};
/** The fixed scenarios. A provider records its cassettes for exactly these requests. */
export declare const modelPortScenarios: readonly ModelPortScenario[];
/**
 * The ModelPort contract cases. `makePort(scenario)` returns a fresh port that answers that
 * scenario's request: `fakeModel([scenario.reply])`, or a provider over cassettes recorded for
 * `scenario.request`. Each case calls it once.
 */
export declare function modelPortContract(makePort: (scenario: ModelPortScenario) => ModelPort): ContractCase[];
export { approvalStoreLifecycleContract, conversationStoreLifecycleContract, opaqueFieldContract, runStoreLifecycleContract, } from './lifecycle-contracts.ts';
export type { LifecycleShape, ListQueryShape, ManagedApprovalStoreShape, ManagedConversationStoreShape, ManagedRunStoreShape, PruneQueryShape, ScopeShape, SummaryShape, } from './managed.ts';
export { promptSourceContract } from './prompt-contract.ts';
export type { PromptEntry, PromptSourceShape } from './prompts.ts';
export type { ChangeOutcomeShape, RecordIndexShape, RecordKeyShape, RecordPageOptionsShape, RecordPageShape, RecordQueryShape, RecordStorageShape, StoredRecordShape, } from './record-storage.ts';
export { recordStorageContract } from './record-storage-contract.ts';
export { type RecordStorageRace, recordStorageRace } from './record-storage-race.ts';
export { type AgentWrapper, runHandleContract } from './run-handle-contract.ts';
export { approvalStoreContract, conversationStoreContract, listableVectorPortContract, runStoreContract, vectorPortContract, } from './store-contracts.ts';
export type { ListableVectorPortShape } from './vectors.ts';
// conversations.d.ts
import type { Clock, ConversationStore } from '@lugos/core';
import { type ManagedConversationStoreShape } from './managed.ts';
/**
 * A `ConversationStore` held in memory: `load` returns the last `last` exchanges of the id (a
 * positive integer, as the core passes it), in append order, and `[]` for an unknown id.
 * `append` stores nothing when the id already holds an exchange with the same `runId`.
 * Given a `clock`, it is a managed store: it also deletes, prunes and lists conversations, each
 * tenant of `scope` a partition of its own, the unscoped one included, and a conversation's
 * `updatedAt` is the time of its last append, read from `clock`.
 */
export declare function memoryConversationStore(): ConversationStore;
export declare function memoryConversationStore(options: {
    readonly clock: Clock;
}): ManagedConversationStoreShape;
// deny-network.d.ts
/** One refused network access. */
export type NetworkAttempt = {
    readonly api: 'fetch' | 'WebSocket' | 'EventSource';
    readonly target: string;
};
/** An installed denial: the attempts it refused, and `restore` to put the previous globals back. */
export type NetworkDenial = {
    readonly attempts: readonly NetworkAttempt[];
    restore(): void;
};
/**
 * Replaces `fetch`, `WebSocket` and `EventSource` with stand-ins that record each attempt and
 * refuse it. Instances stack: `restore()` puts back whatever was installed before, so restore
 * them in reverse order. `restore()` is idempotent.
 */
export declare function denyNetwork(): NetworkDenial;
// index.d.ts
import type { Clock, IdGen, ModelPort, ModelRequest, ModelStreamPart } from '@lugos/core';
/** The shape of `fetch` that recordReplay accepts and returns. */
export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
export type RecordReplayOptions = {
    /** Folder of cassette files, one JSON file per exchange. */
    readonly dir: string;
    readonly mode: 'replay' | 'record';
    /** Record mode only: the fetch that reaches the real service. Defaults to the global fetch. */
    readonly fetch?: Fetch;
    /**
     * More header names to redact, case-insensitive, in recorded requests and responses, besides
     * `authorization`, `api-key`, `x-api-key`, token and cookie headers.
     */
    readonly redactHeaders?: readonly string[];
};
/**
 * One part of a recorded multipart body: a text field, or a file kept as its size and SHA-256
 * digest, in hexadecimal groups of eight, rather than its bytes.
 */
export type CassetteFormField = {
    readonly name: string;
    readonly value: string;
} | {
    readonly name: string;
    readonly filename: string;
    readonly type: string;
    readonly size: number;
    readonly sha256: string;
};
/** A request body: text, or a multipart form as its parts in order, without its boundary. */
export type CassetteBody = string | {
    readonly multipart: readonly CassetteFormField[];
};
/** One recorded exchange, as written to `<dir>/<nnn>-<method>-<path>.json`. */
export type Cassette = {
    readonly request: {
        readonly method: string;
        readonly url: string;
        readonly headers: Readonly<Record<string, string>>;
        readonly body: CassetteBody;
    };
    readonly response: {
        readonly status: number;
        readonly headers: Readonly<Record<string, string>>;
        readonly body: string;
    };
};
/** The key-like strings in `text`: bearer tokens, `sk-` keys, UUID-shaped keys, long hex or base64. */
export declare function findKeyLike(text: string): string[];
/**
 * Returns a fetch function backed by cassettes in `dir`. Replay serves the first unused cassette
 * whose method, URL and normalized body match, and rejects when none does. A multipart body
 * matches part by part, whatever its boundary, and a file part by its name, media type, size
 * and SHA-256 digest; its bytes are never written. Record calls
 * `options.fetch` and writes each exchange, with secret headers (and `options.redactHeaders`)
 * and key-like values redacted, in requests and responses.
 */
export declare function recordReplay(options: RecordReplayOptions): Fetch;
/** One scripted reply: the parts a single model call yields, in order. */
export type Turn = readonly ModelStreamPart[];
/** A scripted `ModelPort` that also exposes every request it received, in order. */
export type FakeModel = ModelPort & {
    readonly requests: readonly ModelRequest[];
};
/**
 * A model port that answers each model call with the next turn of `script`, as given: it neither
 * validates nor repairs a turn. A model call past the script throws synchronously. Once the
 * request's signal is aborted, iteration rejects with `signal.reason`, unwrapped, and yields
 * nothing more. `id` defaults to `fake:model`.
 */
export declare function fakeModel(script: readonly Turn[], options?: {
    readonly id?: string;
}): FakeModel;
/** A clock whose `now()` returns `start`, then advances by `step` milliseconds on each call. */
export declare function fixedClock(start: number, step?: number): Clock;
/** Ids `<prefix>1`, `<prefix>2`, and so on; `prefix` defaults to `id-`. */
export declare function sequentialIds(prefix?: string): IdGen;
export { memoryConversationStore } from './conversations.ts';
export type { LifecycleShape, ListQueryShape, ManagedConversationStoreShape, PruneQueryShape, ScopeShape, SummaryShape, } from './managed.ts';
export { memoryPromptSource, type PromptEntry, type PromptSourceShape } from './prompts.ts';
export { type SeededRandom, seededRandom } from './random.ts';
export { hashEmbedder, type ListableVectorPortShape, memoryVectorPort } from './vectors.ts';
// lifecycle-contracts.d.ts
import type { Clock, JsonValue } from '@lugos/core';
import type { ContractCase } from './contracts.ts';
import type { ManagedApprovalStoreShape, ManagedConversationStoreShape, ManagedRunStoreShape } from './managed.ts';
/**
 * The lifecycle cases of a managed run store. `makeStore(clock)` returns a fresh, empty store
 * whose `updatedAt` reads `clock`; each case calls it once and moves the clock.
 */
export declare function runStoreLifecycleContract(make: (clock: Clock) => ManagedRunStoreShape | Promise<ManagedRunStoreShape>): ContractCase[];
/**
 * The lifecycle cases of a managed approval store, whose unit is a run id: its stored run and
 * every approval record of the run. `makeStore(clock)` as for `runStoreLifecycleContract`.
 */
export declare function approvalStoreLifecycleContract(make: (clock: Clock) => ManagedApprovalStoreShape | Promise<ManagedApprovalStoreShape>): ContractCase[];
/**
 * The lifecycle cases of a managed conversation store, whose unit is a conversation.
 * `makeStore(clock)` as for `runStoreLifecycleContract`.
 */
export declare function conversationStoreLifecycleContract(make: (clock: Clock) => ManagedConversationStoreShape | Promise<ManagedConversationStoreShape>): ContractCase[];
/**
 * The opaque-field cases: a store whose state and ask slots are `JsonValue` keeps any JSON
 * there, an object or a string, deep-equal after a JSON round trip. An adapter that maps a state
 * to typed columns fails them, and cannot be the inner store of an encrypting wrapper.
 */
export declare function opaqueFieldContract(stores: {
    readonly runs?: () => ManagedRunStoreShape<JsonValue> | Promise<ManagedRunStoreShape<JsonValue>>;
    readonly approvals?: () => ManagedApprovalStoreShape<JsonValue, JsonValue> | Promise<ManagedApprovalStoreShape<JsonValue, JsonValue>>;
}): ContractCase[];
// managed.d.ts
import { type ApprovalRecord, type ApprovalUpdate, type ConversationExchange, type Elicitation, type Lease, type RunRecord, type RunWrite, type SerializedRunState, type StoredRun } from '@lugos/core';
/** A managed store method's scope: `tenant` partitions every method, absent included. */
export type ScopeShape = {
    readonly tenant?: string;
    readonly labels?: Readonly<Record<string, string>>;
};
/** One listed record. */
export type SummaryShape = {
    readonly id: string;
    readonly updatedAt: number;
    readonly labels: Readonly<Record<string, string>>;
    readonly status?: RunRecord['status'];
};
/** `list`'s query: an integer `limit` from 1 to 1,000, an opaque `cursor`, closed filters. */
export type ListQueryShape = {
    readonly limit: number;
    readonly cursor?: string;
    readonly labels?: Readonly<Record<string, string>>;
    readonly updatedBefore?: number;
    readonly updatedAfter?: number;
    readonly status?: readonly RunRecord['status'][];
};
/** `prune`'s query: records last written before a finite `before`. */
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
/** A managed run store, with `State` the type of its state slot. */
export interface ManagedRunStoreShape<State = SerializedRunState> extends LifecycleShape {
    readonly kind: 'run';
    create(record: Omit<RunRecord, 'state'> & {
        readonly state: State;
    }, scope?: ScopeShape): Promise<{
        readonly kind: 'ok' | 'conflict';
    }>;
    load(runId: string, scope?: ScopeShape): Promise<(Omit<RunRecord, 'state'> & {
        readonly state: State;
    }) | undefined>;
    acquire(runId: string, version: number, lease: Omit<Lease, 'version'>, now: number, scope?: ScopeShape): Promise<{
        readonly kind: 'ok' | 'conflict';
        readonly record: Omit<RunRecord, 'state'> & {
            readonly state: State;
        };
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
    loadRun(runId: string, scope?: ScopeShape): Promise<(Omit<StoredRun, 'state'> & {
        readonly state: State;
    }) | undefined>;
    claimRun(runId: string, version: number, scope?: ScopeShape): Promise<{
        readonly kind: 'ok' | 'conflict';
        readonly run: Omit<StoredRun, 'state'> & {
            readonly state: State;
        };
    } | {
        readonly kind: 'missing';
    }>;
    put(record: Omit<ApprovalRecord, 'elicitation'> & {
        readonly elicitation?: Ask;
    }, scope?: ScopeShape): Promise<{
        readonly kind: 'ok' | 'conflict';
        readonly record: Omit<ApprovalRecord, 'elicitation'> & {
            readonly elicitation?: Ask;
        };
    }>;
    get(requestId: string, scope?: ScopeShape): Promise<(Omit<ApprovalRecord, 'elicitation'> & {
        readonly elicitation?: Ask;
    }) | undefined>;
    answer(requestId: string, version: number, update: ApprovalUpdate, scope?: ScopeShape): Promise<{
        readonly kind: 'ok' | 'conflict';
        readonly record: Omit<ApprovalRecord, 'elicitation'> & {
            readonly elicitation?: Ask;
        };
    } | {
        readonly kind: 'missing';
    }>;
    pendingFor(query: {
        readonly assignee?: string;
    }, scope?: ScopeShape): Promise<readonly (Omit<ApprovalRecord, 'elicitation'> & {
        readonly elicitation?: Ask;
    })[]>;
    forRun(runId: string, scope?: ScopeShape): Promise<readonly (Omit<ApprovalRecord, 'elicitation'> & {
        readonly elicitation?: Ask;
    })[]>;
}
/** A managed conversation store. */
export interface ManagedConversationStoreShape extends LifecycleShape {
    readonly kind: 'conversation';
    load(conversationId: string, query: {
        readonly last: number;
    }, scope?: ScopeShape): Promise<readonly ConversationExchange[]>;
    append(conversationId: string, exchange: ConversationExchange, scope?: ScopeShape): Promise<void>;
}
/** The partition key of a scope; the empty tenant is refused. */
export declare function tenantOf(scope: ScopeShape | undefined): string;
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
// prompt-contract.d.ts
import type { ContractCase } from './contracts.ts';
import type { PromptEntry, PromptSourceShape } from './prompts.ts';
/**
 * The prompt source contract cases. `make(prompts)` returns a fresh source holding exactly
 * `prompts`; each case calls it once.
 */
export declare function promptSourceContract(make: (prompts: readonly PromptEntry[]) => PromptSourceShape | Promise<PromptSourceShape>): ContractCase[];
// prompts.d.ts
/** One prompt of a fixture: a version of a name, and the labels that point to it. */
export type PromptEntry = {
    readonly name: string;
    readonly version: string;
    readonly text: string;
    readonly labels?: readonly string[];
};
/** A prompt source, structurally the same as @lugos/models's `PromptSource`. */
export type PromptSourceShape = {
    get(ref: {
        readonly name: string;
        readonly version?: string;
        readonly label?: undefined;
    } | {
        readonly name: string;
        readonly label: string;
        readonly version?: undefined;
    }, options?: {
        readonly signal?: AbortSignal;
    }): Promise<Omit<PromptEntry, 'labels'> & {
        readonly label?: string;
    }>;
};
/**
 * A prompt source held in memory, over `{ name, version, text, labels? }` entries. A bare name
 * resolves to the last entry listed for it, a label to the last entry listing it. A missing
 * name, version or label rejects with a `LugosError` coded `prompt_not_found`.
 */
export declare function memoryPromptSource(prompts: readonly PromptEntry[]): PromptSourceShape;
// random.d.ts
/** A deterministic sequence of pseudo-random draws. */
export type SeededRandom = {
    /** A float in [0, 1). */
    next(): number;
    /** An integer in [min, max]. */
    int(min: number, max: number): number;
    /** One element of a non-empty array; throws on an empty one. */
    pick<T>(items: readonly T[]): T;
};
/** A generator whose draws depend only on `seed`: the same seed gives the same sequence. */
export declare function seededRandom(seed: number): SeededRandom;
// record-storage-contract.d.ts
import type { ContractCase } from './contracts.ts';
import type { RecordStorageShape } from './record-storage.ts';
/**
 * The first part of the `RecordStorage` contract: its rules, in one process. `make()` returns a
 * fresh, empty storage; each case calls it once. The second part, `recordStorageRace`, is for a
 * storage that several processes share: this one does not see most of its faults.
 */
export declare function recordStorageContract(make: () => RecordStorageShape | Promise<RecordStorageShape>): ContractCase[];
// record-storage-race.d.ts
import type { RecordStorageShape } from './record-storage.ts';
/** A race: what each process does over the storage it opened, and the check of their common log. */
export type RecordStorageRace = {
    /** How many processes run `work` at once, numbered from 0. */
    readonly workers: number;
    /**
     * One process's part. `log` appends a line to one log that all processes share, and returns once
     * it is there: the order of its lines is the clock of the check. A file opened for appending does.
     */
    work(storage: RecordStorageShape, worker: number, log: (line: string) => void | Promise<void>): Promise<void>;
    /** Rejects with the rule that the storage broke. `lines` is the common log, in its order. */
    check(storage: RecordStorageShape, lines: readonly string[]): Promise<void>;
};
/**
 * The second part of the contract, for a storage that several processes, or several connections,
 * share: one race over one record, drawn from `seed`. Give every race of a storage another seed;
 * start `workers` processes, each with its own storage, and check the common log once they end.
 */
export declare function recordStorageRace(seed: number): RecordStorageRace;
// record-storage.d.ts
export type RecordKeyShape = {
    readonly kind: string;
    readonly tenant?: string;
    readonly id: string;
};
export type RecordIndexShape = {
    readonly status: string;
    readonly group?: string;
    readonly labels: Readonly<Record<string, string>>;
    readonly createdAt: number;
    readonly updatedAt: number;
};
export type StoredRecordShape = {
    readonly revision: number;
    readonly index: RecordIndexShape;
    readonly body: string;
} | {
    readonly revision: number;
    readonly deleted: true;
};
export type ChangeOutcomeShape = 'ok' | 'moved' | 'unknown';
export type RecordQueryShape = {
    readonly tenant?: string;
    readonly status?: readonly string[];
    readonly group?: string;
    readonly labels?: Readonly<Record<string, string>>;
    readonly updatedBefore?: number;
    readonly updatedAfter?: number;
};
export type RecordPageOptionsShape = {
    readonly limit: number;
    readonly order?: 'created' | 'updated';
    readonly cursor?: string;
    readonly bodies?: boolean;
};
export type RecordPageShape = {
    readonly found: readonly {
        readonly key: RecordKeyShape;
        readonly revision: number;
        readonly index: RecordIndexShape;
        readonly body?: string;
    }[];
    readonly cursor?: string;
    readonly damaged: readonly {
        readonly file: string;
        readonly revision: number;
        readonly key?: RecordKeyShape;
    }[];
};
/** `RecordStorage` of `@lugos/stores`. */
export interface RecordStorageShape {
    read(key: RecordKeyShape): Promise<StoredRecordShape | undefined>;
    replace(key: RecordKeyShape, revision: number, body: string, index: RecordIndexShape): Promise<ChangeOutcomeShape>;
    delete(key: RecordKeyShape, revision: number, at: number): Promise<ChangeOutcomeShape>;
    find(kind: string, query: RecordQueryShape, options: RecordPageOptionsShape): Promise<RecordPageShape>;
    purgeMarks(kind: string, before: number): Promise<number>;
}
// run-handle-contract.d.ts
import { type Agent } from '@lugos/core';
import type { ContractCase } from './contracts.ts';
/** Returns the wrapper under test around `agent`, for example `(a) => tracedAgent(a, options)`. */
export type AgentWrapper = (agent: Agent) => Agent;
/**
 * The run-handle contract cases. `wrap(agent)` returns the wrapper under test around `agent`, an
 * agent of the contract's own on a scripted model; each case wraps fresh agents.
 */
export declare function runHandleContract(wrap: AgentWrapper): ContractCase[];
// store-contracts.d.ts
import type { ApprovalRecord, ApprovalStore, ConversationStore, RunStore, SerializedRunState, VectorPort } from '@lugos/core';
import type { ContractCase } from './contracts.ts';
import type { ListableVectorPortShape } from './vectors.ts';
/** JSON with sorted keys, so that values compare whatever the adapter's key order. */
export declare const canonical: (value: unknown) => string;
export declare function expectSame(what: string, actual: unknown, expected: unknown): void;
/**
 * The VectorPort contract cases. `makePort()` returns a fresh, empty port of 3-dimensional
 * vectors; each case calls it once.
 */
export declare function vectorPortContract(makePort: () => VectorPort | Promise<VectorPort>): ContractCase[];
export declare const runState: (runId: string, step: number) => SerializedRunState;
export declare const request: (fields?: Partial<ApprovalRecord>) => ApprovalRecord;
/**
 * The ApprovalStore contract cases. `makeStore()` returns a fresh, empty store; each case calls
 * it once. Expiry is not the store's: it lists a pending record whatever its `expiresAt`.
 */
export declare function approvalStoreContract(makeStore: () => ApprovalStore | Promise<ApprovalStore>): ContractCase[];
/**
 * The ConversationStore contract cases. `makeStore()` returns a fresh, empty store; each case
 * calls it once. `last` is always a positive integer, as the core passes it.
 */
export declare function conversationStoreContract(makeStore: () => ConversationStore | Promise<ConversationStore>): ContractCase[];
/**
 * The RunStore contract cases. `makeStore()` returns a fresh, empty store; each case calls it
 * once. Every loaded record must equal itself after a JSON round trip; journal order is free.
 */
export declare function runStoreContract(makeStore: () => RunStore | Promise<RunStore>): ContractCase[];
/**
 * The listable vector port contract cases (ADR 0020, section 7). Each case stores seven
 * documents, `d` twice, and pages through them with `limit` 2 (one case with 1, then 3); after
 * the first page it deletes the last document listed, which the cursor may name, and one not
 * listed yet. Every other document is listed exactly once, with the fingerprint it was last
 * stored with, and the one deleted before its page is not. A page holds at most `limit`
 * documents, every page but the last has a cursor, and a limit of 0, 1,001 or 1.5 rejects with
 * `config_invalid`, on an empty port and on a full one. `makePort()` returns a fresh, empty port
 * of 3-dimensional vectors; each case calls it once.
 */
export declare function listableVectorPortContract(makePort: () => ListableVectorPortShape | Promise<ListableVectorPortShape>): ContractCase[];
// vectors.d.ts
import { type EmbeddingPort, type VectorPort } from '@lugos/core';
/**
 * An `EmbeddingPort` that hashes each token of a text into one of `dimensions` buckets, with a
 * sign taken from the hash, and L2-normalises the result. Texts sharing tokens get close vectors,
 * whatever their case and punctuation; a text without tokens gets a zero vector. No model, no
 * network: the same text always gives the same vector. `id` defaults to `hash:<dimensions>`.
 */
export declare function hashEmbedder(options: {
    readonly dimensions: number;
    readonly id?: string;
}): EmbeddingPort;
/**
 * A `VectorPort` that also lists its documents, declared structurally: this package cannot import
 * `@lugos/rag`, whose `ListableVectorPort` is assignable to this type and back. `limit` is an
 * integer from 1 to 1,000, another value is refused with `config_invalid` before any read; the
 * cursor is opaque; the last page has none. Every document present for the whole paging is listed
 * exactly once, one deleted between two pages is not listed, and the order is stable for
 * unchanged documents.
 */
export interface ListableVectorPortShape extends VectorPort {
    listDocuments(query: {
        readonly limit: number;
        readonly cursor?: string | undefined;
    }): Promise<{
        readonly items: readonly {
            readonly documentId: string;
            readonly fingerprint: string;
        }[];
        readonly cursor?: string;
    }>;
}
/**
 * A `VectorPort` held in memory. `query` keeps the records whose metadata satisfies the filter,
 * as `matchesFilter` defines it, scores them by cosine similarity (0 against a zero vector), and
 * returns at most `topK`, by similarity descending, equal similarities by `id`. `listDocuments`
 * lists in ascending order of document id by Unicode code point; the cursor is the last id listed.
 */
export declare function memoryVectorPort(): ListableVectorPortShape;

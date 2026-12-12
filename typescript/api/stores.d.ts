// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// domain/errors.d.ts
import { LugosError } from '@lugos/core';
/** A record moved at each of the 50 attempts to change it: nothing was changed. */
export declare class StoreBusy extends LugosError {
    readonly name: string;
    constructor(what: string);
}
/**
 * A change may or may not be done: its storage could not tell, and the record no longer says.
 * Treat the run as after a crash: load it again, and recover it once its lease has expired.
 */
export declare class StoreUnknownOutcome extends LugosError {
    readonly name: string;
    constructor(what: string);
}
/** A record that cannot be read: `file` names it, for a person to look at or to delete it. */
export declare class StoreDamaged extends LugosError {
    readonly name: string;
    readonly file: string;
    /** With them, the record can be deleted; the key is absent when nothing readable names it. */
    readonly revision: number;
    readonly key?: {
        readonly kind: string;
        readonly tenant?: string;
        readonly id: string;
    };
    constructor({ file, revision, key }: Pick<StoreDamaged, 'file' | 'revision' | 'key'>);
}
// domain/rules.d.ts
import type { ApprovalRecord, ApprovalUpdate, ApprovalWrite, Lease, RunClaim, RunRecord, RunStore, RunWrite, SerializedRunState, StoredRun } from '@lugos/core';
/** What a rule answers, and the record it leaves; without `next`, nothing changes. */
export type Decision<Value, Answer> = {
    readonly answer: Answer;
    readonly next?: Value;
};
/** A rule, given the record as read, or undefined when there is none. */
export type Rule<Value, Answer> = (held: Value | undefined) => Decision<Value, Answer>;
type Answer<Method extends keyof RunStore> = Awaited<ReturnType<RunStore[Method]>>;
export declare const createRun: (record: RunRecord) => Rule<RunRecord, Answer<'create'>>;
export declare const acquireRun: (version: number, lease: Omit<Lease, 'version'>, now: number) => Rule<RunRecord, Answer<'acquire'>>;
export declare const writeRun: ({ owner, version }: Omit<Lease, 'expiresAt'>, { entry, expiresAt, ...fields }: RunWrite) => Rule<RunRecord, Answer<'write'>>;
export declare const saveState: (state: SerializedRunState) => Rule<StoredRun, void>;
export declare const claimState: (version: number) => Rule<StoredRun, RunClaim>;
export declare const putRequest: (record: ApprovalRecord) => Rule<ApprovalRecord, ApprovalWrite>;
export declare const answerRequest: (version: number, update: ApprovalUpdate) => Rule<ApprovalRecord, ApprovalWrite | {
    readonly kind: 'missing';
}>;
export {};
// index.d.ts
export { StoreBusy, StoreDamaged, StoreUnknownOutcome } from './domain/errors.ts';
export type { ChangeOutcome, DamagedRecord, FoundRecord, RecordIndex, RecordKey, RecordPage, RecordPageOptions, RecordQuery, RecordStorage, StoredRecord, } from './ports/storage.ts';
export { jsonStorage } from './runtime/json-storage.ts';
export { openStores, type Stores, type StoresOptions } from './runtime/stores.ts';
// ports/storage.d.ts
/**
 * What names a record. An absent `tenant` is a partition of its own, never "every tenant". Two
 * keys are equal when their parts are, byte for byte: case, spaces and accents count.
 */
export type RecordKey = {
    readonly kind: string;
    readonly tenant?: string;
    readonly id: string;
};
/** What `find` can search in a record; the rest is in its body, which a storage never reads. */
export type RecordIndex = {
    readonly status: string;
    /** What the record belongs to, such as the run of an approval. */
    readonly group?: string;
    readonly labels: Readonly<Record<string, string>>;
    /** Any finite number, as given: a storage never rounds a date. */
    readonly createdAt: number;
    readonly updatedAt: number;
};
/** What `read` gives: a record, or the mark a deletion left. Each change adds 1 to `revision`. */
export type StoredRecord = {
    readonly revision: number;
    readonly index: RecordIndex;
    readonly body: string;
} | {
    readonly revision: number;
    readonly deleted: true;
};
/**
 * The outcome of a change. `ok`: it is done, and durable. `moved`: it is not done, because the
 * record is not at the revision given. `unknown`: the storage cannot tell whether it is done, for
 * example after a connection lost during the commit.
 */
export type ChangeOutcome = 'ok' | 'moved' | 'unknown';
/** The records `find` returns: those of one partition that pass every filter given. */
export type RecordQuery = {
    readonly tenant?: string;
    /** One of these. */
    readonly status?: readonly string[];
    readonly group?: string;
    /** Every one of these, equal. */
    readonly labels?: Readonly<Record<string, string>>;
    /** `updatedAt` < this. */
    readonly updatedBefore?: number;
    /** `updatedAt` ≥ this. */
    readonly updatedAfter?: number;
};
/** How `find` pages. */
export type RecordPageOptions = {
    /** An integer from 1 to 1,000. */
    readonly limit: number;
    /** By `createdAt`, the default, or by `updatedAt`; then by id, in the order of its UTF-8 bytes. */
    readonly order?: 'created' | 'updated';
    /** From the previous page of the same query and order; any other is refused. */
    readonly cursor?: string;
    /** Whether each record comes with its body; false by default. */
    readonly bodies?: boolean;
};
/** A record `find` returns. */
export type FoundRecord = {
    readonly key: RecordKey;
    readonly revision: number;
    readonly index: RecordIndex;
    readonly body?: string;
};
/**
 * A record that cannot be read. It can be deleted with its key and its revision, unless the revision
 * is 0: nothing is left of it but its place, which a person removes.
 */
export type DamagedRecord = {
    /** What a person can look for: a file, or a row. */
    readonly file: string;
    readonly revision: number;
    /** Absent when nothing readable names it. */
    readonly key?: RecordKey;
};
/** A page of records; `cursor` is absent on the last one. */
export type RecordPage = {
    readonly found: readonly FoundRecord[];
    readonly cursor?: string;
    /** The records this page could not read. */
    readonly damaged: readonly DamagedRecord[];
};
/** Where lugos keeps records. */
export interface RecordStorage {
    /** The last acknowledged revision of the record, never an older one. */
    read(key: RecordKey): Promise<StoredRecord | undefined>;
    /**
     * Replaces the record, index and body together, if it is still at `revision`; 0 means that it
     * never existed. Over a mark, the mark's revision starts a new record under the same id. `body`
     * is JSON text, kept as given.
     */
    replace(key: RecordKey, revision: number, body: string, index: RecordIndex): Promise<ChangeOutcome>;
    /**
     * Replaces the record with a mark dated `at`, which holds its key and its revision and nothing
     * else, so that a late save is refused. A mark cannot be deleted: `moved`.
     */
    delete(key: RecordKey, revision: number, at: number): Promise<ChangeOutcome>;
    /** One page of the records of `kind` in the query's partition. Marks are never returned. */
    find(kind: string, query: RecordQuery, options: RecordPageOptions): Promise<RecordPage>;
    /**
     * Removes the marks of `kind` dated before `before`, in every partition, and returns their
     * number, which can be short when others change the marks meanwhile. A save older than `before`
     * is no longer refused if its id is used again and reaches the revision it started from.
     */
    purgeMarks(kind: string, before: number): Promise<number>;
}
// runtime/ambient.d.ts
import { type Clock, type IdGen } from '@lugos/core';
export declare const systemClock: Clock;
export declare const randomIds: IdGen;
/** The user of this process; undefined on Windows, where modes do not say who can write a file. */
export declare const currentUser: () => number | undefined;
/** A random wait before one more attempt, longer as attempts go by. */
export declare const pause: (attempt: number) => Promise<void>;
/**
 * The folder of an application's state (XDG Base Directory Specification 0.8):
 * `$XDG_STATE_HOME/<app>/lugos`, or `~/.local/state/<app>/lugos` when the variable is unset,
 * empty or relative.
 */
export declare function stateFolder(app: string): string;
// runtime/json-storage.d.ts
import * as fs from 'node:fs';
import { type IdGen } from '@lugos/core';
import type { RecordStorage } from '../ports/storage.ts';
/** The calls to the file system: a test makes one fail, or ends the process between two. */
export type Files = Pick<typeof fs, 'closeSync' | 'fstatSync' | 'fsyncSync' | 'linkSync' | 'lstatSync' | 'mkdirSync' | 'openSync' | 'readdirSync' | 'readFileSync' | 'readSync' | 'renameSync' | 'rmdirSync' | 'rmSync' | 'statSync' | 'writeSync'>;
/**
 * Keeps records in JSON files under `folder`, for the processes of one machine. Opening creates the
 * folder, readable by its owner only, and fails where the file system has no hard links, or where
 * others can write. Each call blocks the process while the disk works. Files hold what the records
 * hold, in clear.
 */
export declare const jsonStorage: (folder: string) => RecordStorage;
export declare function jsonStorageOver(files: Files, folder: string, ids?: IdGen): RecordStorage;
// runtime/select.d.ts
import type { FoundRecord, RecordPageOptions, RecordQuery } from '../ports/storage.ts';
/** Refuses a text that is empty, or that UTF-8 cannot hold: two such ids could become one. */
export declare function checkName(what: string, text: string): void;
type Whole = FoundRecord & {
    readonly body: string;
};
/** One page of `records`, all of one kind and one partition; `damaged` is the storage's to add. */
export declare function pageOf(records: readonly Whole[], { tenant: _, status, group, labels, updatedBefore, updatedAfter }: RecordQuery, scope: string, { limit, order, cursor, bodies }: RecordPageOptions): {
    readonly found: readonly FoundRecord[];
    readonly cursor?: string;
};
export {};
// runtime/stores.d.ts
import type { ApprovalStore, Clock, IdGen, RunStore } from '@lugos/core';
import type { DamagedRecord, RecordStorage } from '../ports/storage.ts';
/** The stores of one storage, to pass to `createApprovals`. */
export type Stores = {
    readonly runs: RunStore;
    readonly approvals: ApprovalStore;
};
export type StoresOptions = {
    /** Dates the changes; the system's clock by default. */
    readonly clock?: Clock;
    /**
     * Names the changes, so that a store can recognise its own; random by default. Two changes of
     * one `openStores` must never have the same id.
     */
    readonly ids?: IdGen;
    /**
     * Called with the records that `pendingFor` or `forRun` could not read and left
     * out. An approval may wait there: tell a person.
     */
    readonly onDamaged?: (records: readonly DamagedRecord[]) => void;
};
/**
 * Opens the stores of runs and approvals. `{ app }` keeps them in JSON files, in the state folder
 * of that application for the current user; or pass a storage, such as `jsonStorage(folder)` or
 * your own.
 */
export declare function openStores(place: RecordStorage | {
    readonly app: string;
}, { clock, ids, onDamaged }?: StoresOptions): Stores;

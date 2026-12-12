// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The `RecordStorage` port (ADR 0030, section 12; plan.md, M24, "The port"): what a database or a
// folder must do to hold the records of lugos. It knows no rule of lugos: versions, leases and
// answers are decided above it. `recordStorageContract` and `recordStorageRace` of
// `@lugos/testing/contracts` check an implementation.

/**
 * What names a record. An absent `tenant` is a partition of its own, never "every tenant". Two
 * keys are equal when their parts are, byte for byte: case, spaces and accents count.
 */
export type RecordKey = {
  readonly kind: string
  readonly tenant?: string
  readonly id: string
}

/** What `find` can search in a record; the rest is in its body, which a storage never reads. */
export type RecordIndex = {
  readonly status: string
  /** What the record belongs to, such as the run of an approval. */
  readonly group?: string
  readonly labels: Readonly<Record<string, string>>
  /** Any finite number, as given: a storage never rounds a date. */
  readonly createdAt: number
  readonly updatedAt: number
}

/** What `read` gives: a record, or the mark a deletion left. Each change adds 1 to `revision`. */
export type StoredRecord =
  | { readonly revision: number; readonly index: RecordIndex; readonly body: string }
  | { readonly revision: number; readonly deleted: true }

/**
 * The outcome of a change. `ok`: it is done, and durable. `moved`: it is not done, because the
 * record is not at the revision given. `unknown`: the storage cannot tell whether it is done, for
 * example after a connection lost during the commit.
 */
export type ChangeOutcome = 'ok' | 'moved' | 'unknown'

/** The records `find` returns: those of one partition that pass every filter given. */
export type RecordQuery = {
  readonly tenant?: string
  /** One of these. */
  readonly status?: readonly string[]
  readonly group?: string
  /** Every one of these, equal. */
  readonly labels?: Readonly<Record<string, string>>
  /** `updatedAt` < this. */
  readonly updatedBefore?: number
  /** `updatedAt` ≥ this. */
  readonly updatedAfter?: number
}

/** How `find` pages. */
export type RecordPageOptions = {
  /** An integer from 1 to 1,000. */
  readonly limit: number
  /** By `createdAt`, the default, or by `updatedAt`; then by id, in the order of its UTF-8 bytes. */
  readonly order?: 'created' | 'updated'
  /** From the previous page of the same query and order; any other is refused. */
  readonly cursor?: string
  /** Whether each record comes with its body; false by default. */
  readonly bodies?: boolean
}

/** A record `find` returns. */
export type FoundRecord = {
  readonly key: RecordKey
  readonly revision: number
  readonly index: RecordIndex
  readonly body?: string
}

/**
 * A record that cannot be read. It can be deleted with its key and its revision, unless the revision
 * is 0: nothing is left of it but its place, which a person removes.
 */
export type DamagedRecord = {
  /** What a person can look for: a file, or a row. */
  readonly file: string
  readonly revision: number
  /** Absent when nothing readable names it. */
  readonly key?: RecordKey
}

/** A page of records; `cursor` is absent on the last one. */
export type RecordPage = {
  readonly found: readonly FoundRecord[]
  readonly cursor?: string
  /** The records this page could not read. */
  readonly damaged: readonly DamagedRecord[]
}

/** Where lugos keeps records. */
export interface RecordStorage {
  /** The last acknowledged revision of the record, never an older one. */
  read(key: RecordKey): Promise<StoredRecord | undefined>
  /**
   * Replaces the record, index and body together, if it is still at `revision`; 0 means that it
   * never existed. Over a mark, the mark's revision starts a new record under the same id. `body`
   * is JSON text, kept as given.
   */
  replace(
    key: RecordKey,
    revision: number,
    body: string,
    index: RecordIndex,
  ): Promise<ChangeOutcome>
  /**
   * Replaces the record with a mark dated `at`, which holds its key and its revision and nothing
   * else, so that a late save is refused. A mark cannot be deleted: `moved`.
   */
  delete(key: RecordKey, revision: number, at: number): Promise<ChangeOutcome>
  /** One page of the records of `kind` in the query's partition. Marks are never returned. */
  find(kind: string, query: RecordQuery, options: RecordPageOptions): Promise<RecordPage>
  /**
   * Removes the marks of `kind` dated before `before`, in every partition, and returns their
   * number, which can be short when others change the marks meanwhile. A save older than `before`
   * is no longer refused if its id is used again and reaches the revision it started from.
   */
  purgeMarks(kind: string, before: number): Promise<number>
}

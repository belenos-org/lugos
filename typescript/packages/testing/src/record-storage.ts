// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The shape of `RecordStorage`, declared structurally: this package cannot import @lugos/stores,
// whose port is assignable to this shape and back (a type test there checks it).

export type RecordKeyShape = {
  readonly kind: string
  readonly tenant?: string
  readonly id: string
}
export type RecordIndexShape = {
  readonly status: string
  readonly group?: string
  readonly labels: Readonly<Record<string, string>>
  readonly createdAt: number
  readonly updatedAt: number
}
export type StoredRecordShape =
  | { readonly revision: number; readonly index: RecordIndexShape; readonly body: string }
  | { readonly revision: number; readonly deleted: true }
export type ChangeOutcomeShape = 'ok' | 'moved' | 'unknown'
export type RecordQueryShape = {
  readonly tenant?: string
  readonly status?: readonly string[]
  readonly group?: string
  readonly labels?: Readonly<Record<string, string>>
  readonly updatedBefore?: number
  readonly updatedAfter?: number
}
export type RecordPageOptionsShape = {
  readonly limit: number
  readonly order?: 'created' | 'updated'
  readonly cursor?: string
  readonly bodies?: boolean
}
export type RecordPageShape = {
  readonly found: readonly {
    readonly key: RecordKeyShape
    readonly revision: number
    readonly index: RecordIndexShape
    readonly body?: string
  }[]
  readonly cursor?: string
  readonly damaged: readonly {
    readonly file: string
    readonly revision: number
    readonly key?: RecordKeyShape
  }[]
}

/** `RecordStorage` of `@lugos/stores`. */
export interface RecordStorageShape {
  read(key: RecordKeyShape): Promise<StoredRecordShape | undefined>
  replace(
    key: RecordKeyShape,
    revision: number,
    body: string,
    index: RecordIndexShape,
  ): Promise<ChangeOutcomeShape>
  delete(key: RecordKeyShape, revision: number, at: number): Promise<ChangeOutcomeShape>
  find(
    kind: string,
    query: RecordQueryShape,
    options: RecordPageOptionsShape,
  ): Promise<RecordPageShape>
  purgeMarks(kind: string, before: number): Promise<number>
}

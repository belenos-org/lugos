// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The public API of @lugos/stores. Only what this file exports is public.

export { StoreBusy, StoreDamaged, StoreUnknownOutcome } from './domain/errors.ts'
export type {
  ChangeOutcome,
  DamagedRecord,
  FoundRecord,
  RecordIndex,
  RecordKey,
  RecordPage,
  RecordPageOptions,
  RecordQuery,
  RecordStorage,
  StoredRecord,
} from './ports/storage.ts'
export { jsonStorage } from './runtime/json-storage.ts'
export { openStores, type Stores, type StoresOptions } from './runtime/stores.ts'

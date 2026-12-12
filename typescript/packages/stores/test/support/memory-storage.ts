// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The `RecordStorage` of one process. Each method reads, decides and writes without awaiting.
import type { RecordKey, RecordStorage } from '../../src/index.ts'
import { type Kept, nameOf, select } from './select.ts'

export function memoryStorage(): RecordStorage {
  const kept = new Map<string, Kept>()
  const change = (key: RecordKey, revision: number, next: Kept) => {
    const held = kept.get(nameOf(key))
    const deleting = 'deletedAt' in next
    if ((held?.revision ?? 0) !== revision || (deleting && !(held && 'index' in held))) {
      return 'moved'
    }
    kept.set(nameOf(key), next)
    return 'ok'
  }
  return {
    async read(key) {
      const held = kept.get(nameOf(key))
      if (held === undefined) return undefined
      const { revision } = held
      return 'index' in held
        ? { revision, index: held.index, body: held.body }
        : { revision, deleted: true }
    },
    replace: async (key, revision, body, index) =>
      change(key, revision, { key, revision: revision + 1, index, body }),
    delete: async (key, revision, at) =>
      change(key, revision, { key, revision: revision + 1, deletedAt: at }),
    find: async (kind, query, options) => select([...kept.values()], kind, query, options),
    async purgeMarks(kind, before) {
      const old = [...kept].filter(
        ([, held]) => held.key.kind === kind && 'deletedAt' in held && held.deletedAt < before,
      )
      for (const [name] of old) kept.delete(name)
      return old.length
    },
  }
}

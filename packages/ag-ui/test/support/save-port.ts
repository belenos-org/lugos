// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A save port double for the AG-UI tests (M5): it records each save, logs `<name>:<point>` when a
// save is issued and `<name>:<point>:done` when it is answered, and answers `ok` after letting
// pending reactions and macrotasks run, so that a frame written too early would show in between.
import type { JournalEntry, Save, SavePort } from '@lugos/core'
import { settle } from './client.ts'

export type SavePortDouble = SavePort & { readonly saves: Save[] }

export function savePort(
  name: string,
  log: unknown[],
  journal: readonly JournalEntry[] = [],
): SavePortDouble {
  const saves: Save[] = []
  return {
    journal,
    saves,
    async save(save) {
      saves.push(save)
      log.push(`${name}:${save.point}`)
      await settle()
      log.push(`${name}:${save.point}:done`)
      return { kind: 'ok' }
    },
  }
}

// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The SavePort of a durable run over a RunStore (ADR 0008, sections 2 and 3): the created save
// creates the record under a lease, every later save writes under it and renews it.
import type {
  Clock,
  JournalEntry,
  Lease,
  RunParties,
  RunRecord,
  RunStore,
  RunWrite,
  Save,
  SavePort,
} from '@lugos/core'

const LOST = { kind: 'lost' } as const

/**
 * The port of a run held under `lease`: a new run's port (no `runId`) takes its run from its
 * created save, and stores `parties` beside its state; a resumed run's port refuses a created
 * save. A misused port answers `lost`.
 */
export function savePort(
  runs: { readonly store: RunStore; readonly leaseMs: number },
  clock: Clock,
  lease: Omit<Lease, 'expiresAt'>,
  journal: readonly JournalEntry[],
  { runId, parties }: { readonly runId?: string; readonly parties?: RunParties | undefined },
): SavePort {
  let id = runId
  return {
    journal,
    ...(parties && { parties }),
    async save(save) {
      const expiresAt = clock.now() + runs.leaseMs
      if (save.point !== 'created') {
        return id === undefined ? LOST : runs.store.write(id, lease, writeOf(save, expiresAt))
      }
      if (id !== undefined) return LOST
      id = save.state.runId
      const record: RunRecord = {
        runId: id,
        ...(parties && { parties }),
        state: save.state,
        status: 'running',
        version: lease.version,
        lease: { owner: lease.owner, expiresAt },
        journal: [],
      }
      return (await runs.store.create(record)).kind === 'ok' ? { kind: 'ok' } : LOST
    },
  }
}

/** The write of a save: interrupt and end saves release the lease, the others renew it. */
function writeOf(save: Exclude<Save, { readonly point: 'created' }>, expiresAt: number): RunWrite {
  switch (save.point) {
    case 'begin':
    case 'settle':
      return { entry: save.entry, expiresAt }
    case 'interrupt':
      return { state: save.state, status: 'interrupted', expiresAt: null }
    case 'end':
      return { state: save.state, status: 'ended', end: save.end, expiresAt: null }
    default:
      return { state: save.state, expiresAt }
  }
}

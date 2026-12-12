// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// `RunStore` and `ApprovalStore` over any `RecordStorage` (ADR 0030, section 12). A change reads
// the record, decides, and writes if the record has not moved; otherwise it decides again.
import type {
  ApprovalRecord,
  ApprovalStore,
  Clock,
  IdGen,
  RunRecord,
  RunStore,
  StoredRun,
} from '@lugos/core'
import { StoreBusy, StoreUnknownOutcome } from '../domain/errors.ts'
import * as rules from '../domain/rules.ts'
import type { DamagedRecord, RecordIndex, RecordQuery, RecordStorage } from '../ports/storage.ts'
import { pause, randomIds, stateFolder, systemClock } from './ambient.ts'
import { jsonStorage } from './json-storage.ts'
import { checkName } from './select.ts'

/** The stores of one storage, to pass to `createApprovals`. */
export type Stores = { readonly runs: RunStore; readonly approvals: ApprovalStore }

export type StoresOptions = {
  /** Dates the changes; the system's clock by default. */
  readonly clock?: Clock
  /**
   * Names the changes, so that a store can recognise its own; random by default. Two changes of
   * one `openStores` must never have the same id.
   */
  readonly ids?: IdGen
  /**
   * Called with the records that `pendingFor` or `forRun` could not read and left
   * out. An approval may wait there: tell a person.
   */
  readonly onDamaged?: (records: readonly DamagedRecord[]) => void
}

/** How many times a change is tried on a record that moves. */
const ATTEMPTS = 50
/** How many changes a record remembers, to tell the author of a doubtful one that it is done. */
const REMEMBERED = 16

/** The body of a record: what the rules see, and the ids of its last changes, oldest first. */
type Body<Value> = { readonly record: Value; readonly changes: readonly string[] }
type Indexed = Pick<RecordIndex, 'status' | 'group'> & { readonly createdAt?: number }

/**
 * Opens the stores of runs and approvals. `{ app }` keeps them in JSON files, in the state folder
 * of that application for the current user; or pass a storage, such as `jsonStorage(folder)` or
 * your own.
 */
export function openStores(
  place: RecordStorage | { readonly app: string },
  { clock = systemClock, ids = randomIds, onDamaged = () => {} }: StoresOptions = {},
): Stores {
  const storage = 'app' in place ? jsonStorage(stateFolder(place.app)) : place

  // So that ids in sequence, which start again with each process, never name two changes alike.
  const opening = randomIds.next()
  function table<Value>(kind: string, indexed: (value: Value) => Indexed) {
    const read = async (id: string) => {
      checkName(`the id of the ${kind}`, id)
      const held = await storage.read({ kind, id })
      if (held === undefined || 'deleted' in held) return { revision: held?.revision ?? 0 }
      const body: Body<Value> = JSON.parse(held.body)
      return { revision: held.revision, index: held.index, body }
    }
    const change = async <Answer>(id: string, rule: rules.Rule<Value, Answer>): Promise<Answer> => {
      const mine = `${opening}.${ids.next()}`
      for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
        const { revision, index, body } = await read(id)
        const { next, answer } = rule(body?.record)
        if (next === undefined) return answer
        const now = clock.now()
        const { createdAt = index?.createdAt ?? now, ...fields } = indexed(next)
        const changes = [...(body?.changes ?? []), mine].slice(-REMEMBERED)
        const outcome = await storage.replace(
          { kind, id },
          revision,
          JSON.stringify({ ...body, record: next, changes }),
          { ...fields, labels: index?.labels ?? {}, createdAt, updatedAt: now },
        )
        if (outcome === 'ok') return answer
        if (outcome === 'unknown') {
          if ((await read(id)).body?.changes.includes(mine)) return answer
          throw new StoreUnknownOutcome(`${kind} ${id}`)
        }
        await pause(attempt)
      }
      throw new StoreBusy(`${kind} ${id}`)
    }
    const list = async (query: RecordQuery): Promise<Value[]> => {
      const values: Value[] = []
      for (let cursor: string | undefined; ; ) {
        const options = { limit: 1_000, bodies: true, ...(cursor !== undefined && { cursor }) }
        const page = await storage.find(kind, query, options)
        if (page.damaged.length > 0) onDamaged(page.damaged)
        for (const { body = '' } of page.found) {
          const { record }: Body<Value> = JSON.parse(body)
          values.push(record)
        }
        if (page.cursor === undefined) return values
        cursor = page.cursor
      }
    }
    return { get: async (id: string) => (await read(id)).body?.record, change, list }
  }

  const runs = table<RunRecord>('run', ({ status }) => ({ status }))
  const states = table<StoredRun>('approval-run', ({ claimed }) => ({
    status: claimed ? 'claimed' : 'waiting',
  }))
  const requests = table<ApprovalRecord>('approval', ({ status, runId, createdAt }) => ({
    status,
    group: runId,
    createdAt,
  }))
  return {
    runs: {
      create: (record) => runs.change(record.runId, rules.createRun(record)),
      load: runs.get,
      acquire: (runId, version, lease, now) =>
        runs.change(runId, rules.acquireRun(version, lease, now)),
      write: (runId, lease, update) => runs.change(runId, rules.writeRun(lease, update)),
    },
    approvals: {
      saveRun: (runId, state) => states.change(runId, rules.saveState(state)),
      loadRun: states.get,
      claimRun: (runId, version) => states.change(runId, rules.claimState(version)),
      put: (record) => requests.change(record.requestId, rules.putRequest(record)),
      get: requests.get,
      answer: (requestId, version, update) =>
        requests.change(requestId, rules.answerRequest(version, update)),
      async pendingFor({ assignee }) {
        const pending = await requests.list({ status: ['pending'] })
        return pending.filter(
          ({ assignees }) => assignee === undefined || assignees.includes(assignee),
        )
      },
      forRun: (runId) => requests.list({ group: runId }),
    },
  }
}

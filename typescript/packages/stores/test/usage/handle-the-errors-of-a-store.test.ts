// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: tell apart what can go wrong in a store. A conflict is an ordinary answer; these three are
// errors. `StoreBusy`: nothing was changed, try later. `StoreUnknownOutcome`: the change may be
// done, so treat the run as after a crash. `StoreDamaged`: a file must be looked at by a person.
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type ApprovalRecord, LugosError } from '@lugos/core'
import {
  type DamagedRecord,
  jsonStorage,
  openStores,
  type RecordStorage,
  StoreBusy,
  StoreDamaged,
  type StoresOptions,
  StoreUnknownOutcome,
} from '@lugos/stores'
import { fixedClock } from '@lugos/testing'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

let folder = ''
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'desk-'))
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))

const request = (requestId: string): ApprovalRecord => ({
  requestId,
  runId: 'run-1',
  assignees: ['ana'],
  createdAt: 1,
  expiresAt: 2,
  status: 'pending',
  version: 0,
})
/** What the application does with an error of a store. */
function advice(error: unknown): string {
  if (error instanceof StoreBusy) return 'try again later'
  if (error instanceof StoreUnknownOutcome) return 'recover the run once its lease has expired'
  if (error instanceof StoreDamaged) return `look at ${error.file}`
  return error instanceof LugosError ? error.code : 'unexpected'
}

describe('handle the errors of a store', () => {
  it('given a damaged request among two, when the queue is read, then the other one is there and the application is told which file to look at; loading the damaged one throws, until a person deletes it', async () => {
    const reports: DamagedRecord[] = []
    const storage = jsonStorage(folder)
    const options: StoresOptions = {
      clock: fixedClock(1_000),
      ids: { next: () => crypto.randomUUID() },
      onDamaged: (records) => reports.push(...records),
    }
    const { approvals } = openStores(storage, options)
    await approvals.put(request('request-1'))
    await approvals.put(request('request-2'))
    const files = readdirSync(folder, { recursive: true, encoding: 'utf8' })
    const file = files.find((name) => /id=request-1\/.*1\.json$/.test(name)) ?? ''
    writeFileSync(join(folder, file), 'half a rec')

    expect(await approvals.pendingFor({ assignee: 'ana' })).toEqual([request('request-2')])
    const key = { kind: 'approval', id: 'request-1' }
    expect(reports).toEqual([{ file, key, revision: 1 }])
    const error = await approvals.get('request-1').catch((thrown: unknown) => thrown)
    expect(advice(error)).toBe(`look at ${file}`)

    for (const { key, revision } of reports) {
      if (key) expect(await storage.delete(key, revision, 2_000)).toBe('ok')
    }
    expect(await approvals.get('request-1')).toBeUndefined()
  })

  it('given a database whose answers get lost, then one where others change the record without end, when a request is recorded, then the two errors say what is known', async () => {
    const storage = jsonStorage(folder)
    const answering = (outcome: 'unknown' | 'moved'): RecordStorage => ({
      ...storage,
      replace: async () => outcome,
    })
    for (const [outcome, expected] of [
      ['unknown', 'recover the run once its lease has expired'],
      ['moved', 'try again later'],
    ] as const) {
      const { approvals } = openStores(answering(outcome))
      const error = await approvals.put(request('request-1')).catch((thrown: unknown) => thrown)
      expect(advice(error)).toBe(expected)
    }
  })
})

// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-STO1 (plan.md, M24): the two parts of the `RecordStorage` contract against the JSON storage,
// a right storage in memory, a right one in simple files, and the storages broken on purpose,
// each refused by name.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { recordStorageContract } from '@lugos/testing/contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { jsonStorage, type RecordStorage } from '../../src/index.ts'
import { FAULTS, type Fault, fileStorage } from '../support/file-storage.ts'
import { memoryStorage } from '../support/memory-storage.ts'
import { race, verdict } from '../support/races.ts'

const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})
const fresh = () => {
  const folder = mkdtempSync(join(tmpdir(), 'lugos-storage-'))
  folders.push(folder)
  return folder
}

/** The rules of the first part that `make`'s storage breaks: the failing cases' names. */
async function brokenRules(make: () => RecordStorage): Promise<string[]> {
  const cases = recordStorageContract(make)
  expect(cases.length).toBeGreaterThan(0)
  const names: string[] = []
  for (const { name, run } of cases) await run().catch(() => names.push(name))
  return names
}

const SEEDS = Array.from({ length: 12 }, (_, seed) => seed)
/** The rules of the second part that the storage breaks, over every seed. */
async function brokenRaces(variant: string = 'none') {
  const folder = fresh()
  await race(folder, variant, SEEDS)
  const said = await Promise.all(SEEDS.map((seed) => verdict(folder, variant, seed)))
  return [...new Set(said.flatMap((message) => message?.split(':')[0] ?? []))].sort()
}

/** The rule that names each fault: of the first part, then of the second, where it shows. */
const NAMED: Readonly<Record<Fault, { readonly rules?: string; readonly races?: string }>> = {
  'look-then-write': {
    rules: 'replace: of eight changes at once from one revision, one is accepted',
    races: 'one change per revision',
  },
  'revision ignored': {
    rules: 'replace: a change from any other revision is refused and changes nothing',
    races: 'one change per revision',
  },
  'index not updated': {
    rules: 'find: the filters read the index of the last change',
    races: 'the index changes with the body',
  },
  'order lost': {
    rules:
      'find: records come by creation, or by last change when asked, then by id in the order of its UTF-8 bytes',
  },
  'stale read': { races: 'a read gives the last acknowledged change' },
  'accepted change reported as refused': { races: 'a refused change is not done' },
  'purged record that comes back': {
    rules:
      'delete: over a mark, a late save and a creation as new are refused, and a creation from its revision starts a new record',
    // Its id is new again, so revision 1 is made twice.
    races: 'one change per revision',
  },
}

describe('the RecordStorage contract', () => {
  it('FR-STO1: given the JSON storage, one in memory, a simple one in files that several processes share and the seven storages broken on purpose, when the rules run in one process, then the three right ones pass, each broken one that shows there is refused by the rule it breaks, and the others pass', async () => {
    expect(await brokenRules(memoryStorage)).toEqual([])
    expect(await brokenRules(() => fileStorage(fresh()))).toEqual([])
    expect(await brokenRules(() => jsonStorage(fresh()))).toEqual([])
    for (const fault of FAULTS) {
      const rules = await brokenRules(() => fileStorage(fresh(), fault))
      const { rules: named } = NAMED[fault]
      if (named === undefined) expect(rules, fault).toEqual([])
      else expect(rules, fault).toContain(named)
    }
    // Each case flushes its files: slow on a disk that others keep busy.
  }, 60_000)

  it('FR-STO1: given the same storages in files, when processes race over each, then the JSON storage and the simple one pass, and so does one that sometimes cannot tell, and each broken one that races is refused by the rule it breaks', async () => {
    expect(await brokenRaces('json')).toEqual([])
    expect(await brokenRaces()).toEqual([])
    expect(await brokenRaces('doubtful')).toEqual([])
    for (const fault of FAULTS) {
      const rules = await brokenRaces(fault)
      const { races: named } = NAMED[fault]
      if (named === undefined) expect(rules, fault).toEqual([])
      else expect(rules, fault).toContain(named)
    }
  }, 60_000)
})

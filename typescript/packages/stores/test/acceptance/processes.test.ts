// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-STO3, FR-STO4 and FR-STO5 (plan.md, M24), in the short version of the normal gate: real
// processes, killed, racing, and writing histories. The full counts are in
// docs/context/usage/m24-campaign.md, run by scripts/stores-campaign/run.sh.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { answers, histories, kills, resumes } from '../support/campaign.ts'
import { SHIPPED } from '../support/storages.ts'

const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})
const fresh = () => {
  const folder = mkdtempSync(join(tmpdir(), 'lugos-campaign-'))
  folders.push(folder)
  return folder
}
/** What each problem is about, without its scenario. */
const kinds = (problems: readonly string[]) => [
  ...new Set(problems.map((problem) => /: ([a-z ]+)/.exec(problem)?.[1])),
]

describe('several processes over one storage', () => {
  it('FR-STO3: given a run that waits for an approval, then has an outside effect, when its process is killed at each of 24 moments and another finishes the run, then the effect is done once, each acknowledged answer is on the disk and every file is whole; a storage that answers before it writes and one that writes in place are caught', async () => {
    for (const storage of SHIPPED) {
      expect(await kills(storage, fresh(), 24), storage).toEqual({ count: 24, problems: [] })
    }
    const early = await kills('json that answers before it writes', fresh(), 24)
    expect(kinds(early.problems)).toContain('doubled effect')
    const inPlace = await kills('json written in place', fresh(), 24)
    expect(kinds(inPlace.problems)).toContain('unreadable record')
  }, 60_000)

  it('FR-STO4: given an answered run and eight processes that resume it, then 40 requests and six processes that answer them all, when they race, then one process has the run, one effect is done and each request keeps the one answer that was accepted; a storage that looks, then writes, is caught', async () => {
    for (const storage of SHIPPED) {
      expect(await resumes(storage, fresh(), 4), storage).toEqual({ count: 4, problems: [] })
      expect(await answers(storage, fresh(), 40), storage).toEqual({ count: 40, problems: [] })
    }
    expect((await resumes('look-then-write', fresh(), 2)).problems).not.toEqual([])
    expect((await answers('look-then-write', fresh(), 40)).problems).not.toEqual([])
  }, 60_000)

  it('FR-STO5: given five processes that create, load, take, write, release and end a run, and save, claim, ask for and answer an approval, when their answers are checked, then one order explains them all, also for a right storage that sometimes cannot tell; the broken storages whose fault shows in these races are refused', async () => {
    for (const storage of [...SHIPPED, 'doubtful']) {
      expect(await histories(storage, fresh(), 12), storage).toEqual({ count: 12, problems: [] })
    }
    for (const storage of [
      'look-then-write',
      'revision ignored',
      'stale read',
      'accepted change reported as refused',
    ]) {
      expect((await histories(storage, fresh(), 6)).problems, storage).not.toEqual([])
    }
  }, 60_000)
})

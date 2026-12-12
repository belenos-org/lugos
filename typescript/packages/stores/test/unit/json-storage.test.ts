// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The JSON storage when the disk, or the time, goes wrong (plan.md, M24: FR-STO9, FR-STO10,
// FR-STO21, FR-STO22). The calls to the file system pass through the test, which makes one fail or
// lets other processes work between two of them.
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  jsonStorage,
  openStores,
  type RecordStorage,
  StoreBusy,
  StoreDamaged,
  StoreUnknownOutcome,
} from '../../src/index.ts'
import { type Files, jsonStorageOver } from '../../src/runtime/json-storage.ts'
import { draftsIn, revisionsOf } from '../support/disk.ts'
import { memoryStorage } from '../support/memory-storage.ts'
import { requestOf, runOf, stateOf } from '../support/records.ts'

let folder = ''
beforeEach(() => {
  folder = fs.mkdtempSync(join(tmpdir(), 'lugos-json-'))
})
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }))

const key = { kind: 'approval-run', id: 'run-1' }
const index = { status: 'waiting', labels: {}, createdAt: 1, updatedAt: 1 }
const drafts = () => draftsIn(folder)
/** Another process: see test/support/others.ts. */
function others(what: string, count = 0): boolean {
  const path = join(import.meta.dirname, '../support/others.ts')
  const args = [path, what, folder, String(count)]
  const { status, signal, stderr } = spawnSync(process.execPath, args, { encoding: 'utf8' })
  expect(status === 0 || signal === 'SIGKILL', stderr).toBe(true)
  return signal === 'SIGKILL'
}
/** A storage where `between` happens once, just after a change took its name. */
function pausedAfterNaming(between: () => void): RecordStorage {
  let slept = false
  const linkSync: Files['linkSync'] = (from, to) => {
    fs.linkSync(from, to)
    if (slept || !String(to).includes('kind=')) return
    slept = true
    between()
  }
  return jsonStorageOver({ ...fs, linkSync }, folder)
}
const everything = () =>
  fs
    .readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .filter((name) => fs.statSync(join(folder, name)).isFile())
    .map((name) => fs.readFileSync(join(folder, name), 'utf8'))
    .join('\n')

describe('a JSON storage on a disk that fails', () => {
  it('FR-STO9: given a file system that refuses hard links, when the storage opens, then it fails, names the folder and the need, and leaves nothing', () => {
    const linkSync = () => {
      throw Object.assign(new Error('EPERM: operation not permitted, link'), { code: 'EPERM' })
    }
    expect(() => jsonStorageOver({ ...fs, linkSync }, folder)).toThrow(
      /hard links.*give another one.*EPERM/,
    )
    expect(fs.readdirSync(folder)).toEqual([])
    fs.writeFileSync(join(folder, 'a file'), '')
    expect(() => jsonStorage(join(folder, 'a file'))).toThrow(/cannot keep records in/)
  })

  it('FR-STO9: given a disk that takes 7 bytes at a time, then one that is full, when a record is saved, then it is whole, or the save fails and the record is as it was', async () => {
    const small: Files = {
      ...fs,
      writeSync: (opened: number, bytes: unknown, at?: unknown, length?: unknown) =>
        bytes instanceof Uint8Array
          ? fs.writeSync(opened, bytes, Number(at), Math.min(7, Number(length)))
          : 0,
    }
    const body = JSON.stringify({ text: 'é'.repeat(100) })
    expect(await jsonStorageOver(small, folder).replace(key, 0, body, index)).toBe('ok')
    const held = { revision: 1, index, body }
    expect(await jsonStorage(folder).read(key)).toEqual(held)

    const full = jsonStorageOver({ ...fs, writeSync: () => 0 }, folder)
    await expect(full.replace(key, 1, '{}', index)).rejects.toThrow(/the disk takes no more/)
    expect(await jsonStorage(folder).read(key)).toEqual(held)
    expect(drafts()).toEqual([])
  })

  it('FR-STO9: given a process killed before each call that a save or a deletion makes, when another reads, then it finds the record whole, before or after the change; and a save removes the drafts left for more than an hour, not the others', async () => {
    for (const what of ['die in a save', 'die in a deletion']) {
      let left = 0
      let steps = 0
      for (let died = true; died; steps++) {
        fs.rmSync(folder, { recursive: true, force: true })
        const storage = jsonStorage(folder)
        for (let n = 0; n < 9; n++) await storage.replace(key, n, `{"n":${n}}`, index)
        died = others(what, steps + 1)
        const held = await storage.read(key)
        const now = held && 'body' in held ? held.body : 'deleted'
        const after = what === 'die in a save' ? '{"after":true}' : 'deleted'
        expect([`{"n":8}`, after], `${what}, step ${steps + 1}`).toContain(now)
        if (!died) expect(now).toBe(after)
        for (const path of drafts()) {
          left++
          const old = new Date(Date.now() - 2 * 3_600_000)
          fs.utimesSync(path, old, old)
        }
        const [last = ''] = revisionsOf(folder, 'run-1').slice(-1)
        const young = join(dirname(last), '.young.draft')
        fs.writeFileSync(young, '')
        const recent = new Date(Date.now() - 1_800_000)
        fs.utimesSync(young, recent, recent)
        const { revision = 0 } = held ?? {}
        if (held && 'body' in held) {
          expect(await jsonStorage(folder).replace(key, revision, '{}', index)).toBe('ok')
          expect(drafts()).toEqual([young])
        } else {
          // A new record over the mark removes every draft: they hold what was deleted.
          expect(await jsonStorage(folder).replace(key, revision, '{}', index)).toBe('ok')
          expect(drafts()).toEqual([])
        }
      }
      expect(left, what).toBeGreaterThan(2)
      expect(steps, what).toBeGreaterThan(15)
    }
  }, 60_000)
})

describe('a writer that sleeps after its change', () => {
  it('FR-STO10: given others that change the record 3, 12 and 20 times meanwhile, when it wakes, then it recognises its change the first two times, and the third one throws StoreUnknownOutcome', async () => {
    for (const [count, recognised] of [
      [3, true],
      [12, true],
      [20, false],
    ] as const) {
      fs.rmSync(folder, { recursive: true, force: true })
      await openStores(jsonStorage(folder)).approvals.saveRun('run-1', stateOf('run-1'))
      const { approvals } = openStores(pausedAfterNaming(() => others('save', count)))
      const claim = approvals.claimRun('run-1', 1)
      if (recognised) expect(await claim).toMatchObject({ kind: 'ok', run: { claimed: true } })
      else await expect(claim).rejects.toBeInstanceOf(StoreUnknownOutcome)
      const run = await openStores(jsonStorage(folder)).approvals.loadRun('run-1')
      expect(run).toEqual({
        state: stateOf('run-1', `${count - 1}`),
        version: 1 + count,
        claimed: false,
      })
    }
  }, 30_000)

  it('FR-STO10: given the record purged meanwhile, its mark included, when it wakes, then the call throws and no purged content comes back', async () => {
    const { approvals } = openStores(jsonStorage(folder))
    await approvals.saveRun('run-1', stateOf('run-1', 'a secret'))
    const late = openStores(pausedAfterNaming(() => others('purge')))
    const save = late.approvals.saveRun('run-1', stateOf('run-1', 'a secret'))
    await expect(save).rejects.toBeInstanceOf(StoreUnknownOutcome)
    expect(await approvals.loadRun('run-1')).toBeUndefined()
    expect(everything()).not.toContain('a secret')
  })

  it('FR-STO10: given a writer that sleeps just before its change takes its name, and others that make and delete the record, or change it 9 times, when it wakes, then it never says that the change is done, and the record is as the others left it', async () => {
    for (const [start, count] of [
      [0, 0],
      [0, 9],
      [1, 0],
      [1, 9],
    ] as const) {
      fs.rmSync(folder, { recursive: true, force: true })
      const storage = jsonStorage(folder)
      for (let n = 0; n < start; n++) await storage.replace(key, n, '"others"', index)
      let slept = false
      const sleep = (to: fs.PathLike) => {
        if (slept || !String(to).includes('id=run-1')) return
        slept = true
        if (start === 0) others('save', 1)
        others(count === 0 ? 'delete' : 'save', count)
      }
      const files: Files = {
        ...fs,
        linkSync(from, to) {
          sleep(to)
          fs.linkSync(from, to)
        },
        renameSync(from, to) {
          sleep(to)
          fs.renameSync(from, to)
        },
      }
      const late = jsonStorageOver(files, folder)
      const outcome = await late.replace(key, start, '"late"', index)
      expect(outcome, `from ${start}`).not.toBe('ok')
      const held = await jsonStorage(folder).read(key)
      if (count === 0)
        expect(held).toEqual({ revision: start + 1 + (start === 0 ? 1 : 0), deleted: true })
      else expect(held).toMatchObject({ revision: 10 })
      expect(everything()).not.toContain('"late"')
    }
  }, 30_000)

  it('FR-STO10: given a record deleted, and a process that finishes the deletion while a writer starts a new record from the mark, when the writer goes on, then its change is done, not refused', async () => {
    const storage = jsonStorage(folder)
    await storage.replace(key, 0, '1', index)
    await storage.delete(key, 1, 10)
    let slept = false
    const linkSync: Files['linkSync'] = (from, to) => {
      // Finishing a deletion removes every draft, this one included.
      if (!slept && String(to).includes('kind=')) others('delete')
      slept ||= String(to).includes('kind=')
      fs.linkSync(from, to)
    }
    const late = jsonStorageOver({ ...fs, linkSync }, folder)
    expect(await late.replace(key, 2, '3', index)).toBe('ok')
    expect(await storage.read(key)).toMatchObject({ revision: 3, body: '3' })
  })

  it('FR-STO10: given a deletion that sleeps after its mark took its name, and a process that finishes it, when it goes on, then the mark stays and refuses a late save', async () => {
    const storage = jsonStorage(folder)
    await storage.replace(key, 0, '1', index)
    expect(await pausedAfterNaming(() => others('delete')).delete(key, 1, 10)).not.toBe('moved')
    expect(await storage.read(key)).toEqual({ revision: 2, deleted: true })
    expect(await storage.replace(key, 1, '"late"', index)).toBe('moved')
  })

  it('FR-STO10: given a storage that loses its connection after the commit, or before it, when a run is created, then the change is recognised, or the call throws', async () => {
    const storage = memoryStorage()
    const after = {
      ...storage,
      async replace(...change: Parameters<RecordStorage['replace']>) {
        await storage.replace(...change)
        return 'unknown' as const
      },
    }
    expect(await openStores(after).runs.create(runOf('run-1'))).toEqual({ kind: 'ok' })
    const before = { ...storage, replace: async () => 'unknown' as const }
    const create = openStores(before).runs.create(runOf('run-2'))
    await expect(create).rejects.toMatchObject({ code: 'store_unknown_outcome' })
  })

  it('FR-STO10: given a plain late writer, after 20 changes, when it claims the run or saves from the revision it read, then it gets an ordinary conflict', async () => {
    const storage = jsonStorage(folder)
    const { approvals } = openStores(storage)
    for (let n = 0; n < 21; n++) await approvals.saveRun('run-1', stateOf('run-1', `${n}`))
    expect(await approvals.claimRun('run-1', 1)).toMatchObject({ kind: 'conflict' })
    const last = await storage.read(key)
    for (const revision of [0, 1, 20]) {
      expect(await storage.replace(key, revision, '{}', index), `${revision}`).toBe('moved')
    }
    expect(await storage.read(key)).toEqual(last)
    // At most eight copies of a record stay on the disk.
    expect(revisionsOf(folder, 'run-1')).toHaveLength(8)
  })
})

describe('a record that cannot be used', () => {
  it('FR-STO21: given one damaged record among three, its older revisions whole, when it is loaded and the requests are listed, then loading fails and names the file, and the list has the others and names the damaged one', async () => {
    const storage = jsonStorage(folder)
    const named: unknown[] = []
    const { approvals } = openStores(storage, { onDamaged: (records) => named.push(records) })
    for (const n of [1, 2, 3]) await approvals.put(requestOf(`request-${n}`, n))
    const [older = ''] = revisionsOf(folder, 'request-2')
    const path = join(dirname(older), '2.json')
    const file = relative(folder, path)
    const damaged = { file, revision: 2, key: { kind: 'approval', id: 'request-2' } }
    const whole = fs.readFileSync(older, 'utf8')
    const second = whole.replace('"revision":1', '"revision":2')
    const elsewhere = second.replace('"id":"request-2"', '"id":"request-9"')
    for (const text of ['', second.slice(0, -20), whole, elsewhere, '{}', 'null']) {
      fs.writeFileSync(path, text)
      const error = await approvals.get('request-2').catch((thrown) => thrown)
      expect(error, text).toBeInstanceOf(StoreDamaged)
      expect(error).toMatchObject({ code: 'store_damaged', ...damaged })
      expect(error.message).toContain(file)
      const page = await storage.find('approval', {}, { limit: 1 })
      expect(page.damaged).toEqual([damaged])
      const { cursor = '' } = page
      const next = await storage.find('approval', {}, { limit: 1, cursor })
      expect([...page.found, ...next.found].map((each) => each.key.id)).toEqual([
        'request-1',
        'request-3',
      ])
      expect(next.damaged).toEqual([])
      const pending = await approvals.pendingFor({ assignee: 'ana' })
      expect(pending).toEqual([requestOf('request-1', 1), requestOf('request-3', 3)])
      expect(named.splice(0)).toEqual([[damaged]])
    }
    fs.writeFileSync(path, second)
    expect(await approvals.get('request-2')).toEqual(requestOf('request-2', 2))
  })

  it('FR-STO22: given a record that moves at each attempt, when a store changes it, then it stops after 50 attempts with StoreBusy and nothing changed; given a listing that shows a folder without its revisions once, then the record is found', async () => {
    const storage = jsonStorage(folder)
    const { runs } = openStores(storage)
    await runs.create(runOf('run-1'))
    let attempts = 0
    const began = performance.now()
    const moving = {
      ...storage,
      async replace() {
        attempts++
        return 'moved' as const
      },
    }
    const taken = openStores(moving).runs.acquire('run-1', 0, { owner: 'p1', expiresAt: 10 }, 1)
    await expect(taken).rejects.toBeInstanceOf(StoreBusy)
    expect(attempts).toBe(50)
    // It waits between two attempts, longer and longer.
    expect(performance.now() - began).toBeGreaterThan(300)
    expect(await runs.load('run-1')).toEqual(runOf('run-1'))

    const life = dirname(revisionsOf(folder, 'run-1')[0] ?? '')
    let missed = 0
    const readdirSync = new Proxy(fs.readdirSync, {
      apply: (list, self, [path, ...rest]) =>
        String(path) === life && missed++ === 0 ? [] : Reflect.apply(list, self, [path, ...rest]),
    })
    const blinking = openStores(jsonStorageOver({ ...fs, readdirSync }, folder))
    expect(await blinking.runs.load('run-1')).toEqual(runOf('run-1'))
    expect(missed).toBeGreaterThan(1)
  }, 20_000)
})

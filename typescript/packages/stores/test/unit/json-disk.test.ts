// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// What a JSON storage leaves on the disk, and what it does when processes stop, or sleep, between
// two of its calls (plan.md, M24: FR-STO9, FR-STO10, FR-STO21).
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { jsonStorage, openStores, StoreDamaged, StoreUnknownOutcome } from '../../src/index.ts'
import { type Files, jsonStorageOver } from '../../src/runtime/json-storage.ts'
import { draftsIn, holds, pathsIn, revisionsOf, type Step, traced, upTo } from '../support/disk.ts'
import { memoryStorage } from '../support/memory-storage.ts'
import { Actor, type Asked, quick, sample, textOf } from '../support/pauses.ts'
import { requestOf, runOf } from '../support/records.ts'

let folder = ''
const fresh = () => {
  fs.rmSync(folder, { recursive: true, force: true })
  folder = fs.mkdtempSync(join(tmpdir(), 'lugos-disk-'))
}
beforeEach(fresh)
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }))

/** The record of pauses.ts. */
const key = { kind: 'k', id: 'r' }
const index = { status: 'open', labels: {}, createdAt: 1, updatedAt: 1 }
const ask = (who: string, asked: Asked) => new Actor(folder, who, asked).run()
const calm = () => jsonStorageOver(quick, folder)
const read = () => calm().read(key)
/** A record changed `saves` times, then deleted by a process that dies just after its mark. */
async function halfDeleted(saves: number) {
  for (let calls = 1; ; calls++) {
    fresh()
    for (let n = 0; n < saves; n++) await ask(`old-${n}`, { op: 'replace', revision: n })
    await new Actor(folder, 'd', { op: 'delete', revision: saves }).run(calls)
    const held = await read()
    if (held && 'deleted' in held) return held.revision
  }
}
const age = (hours: number) => {
  const at = new Date(Date.now() - hours * 3_600_000)
  for (const path of draftsIn(folder)) fs.utimesSync(path, at, at)
}

describe('processes that sleep', () => {
  it('FR-STO10: given two processes that create, save, delete or purge one record, each paused before any of its calls while others work, when they go on or die, then a model of the port explains every answer and every read, and a deletion leaves no text, over 4,000 cases of a fixed seed', async () => {
    expect(await sample(folder, 24, 4_000)).toEqual([])
  }, 60_000)

  it('FR-STO10: given a creation that another one overtakes, on a file system that answers ENOTEMPTY and on one that answers EEXIST, when its record takes its place, then it is refused and the other one stays', async () => {
    for (const code of ['ENOTEMPTY', 'EEXIST']) {
      fresh()
      let overtaken = false
      const renameSync = new Proxy(fs.renameSync, {
        apply(rename, self, args) {
          if (!overtaken) {
            overtaken = true
            void jsonStorageOver(quick, folder).replace(key, 0, '"first"', index)
            expect(() => Reflect.apply(rename, self, args)).toThrow()
            throw Object.assign(new Error(code), { code })
          }
          return Reflect.apply(rename, self, args)
        },
      })
      const storage = jsonStorageOver({ ...fs, renameSync }, folder)
      const outcome = await storage.replace(key, 0, '"second"', index).catch(String)
      expect(outcome).toBe('moved')
      expect(await read()).toMatchObject({ body: '"first"' })
    }
  })

  it('FR-STO10: given a save asleep just after its change took its name, when another one follows it, then it answers ok', async () => {
    await ask('first', { op: 'replace', revision: 0 })
    const writer = new Actor(folder, 'a', { op: 'replace', revision: 1 })
    await writer.run('linkSync')
    await writer.run('rmSync')
    expect(await ask('b', { op: 'replace', revision: 2 })).toEqual({ outcome: 'ok' })
    expect(await writer.run()).toEqual({ outcome: 'ok' })
  })

  it('FR-STO10: given another process that removes a folder while this one makes it, when a record is created, deleted, purged and created again, then each is done', async () => {
    for (const code of ['EEXIST', 'ENOENT']) {
      fresh()
      let calls = 0
      let opened = false
      const mkdirSync = new Proxy(fs.mkdirSync, {
        apply(make, self, args) {
          // What mkdir says when the folder that it found, or made, is gone.
          if (opened && ++calls % 2 === 1) throw Object.assign(new Error(code), { code })
          return Reflect.apply(make, self, args)
        },
      })
      const storage = jsonStorageOver({ ...fs, mkdirSync }, folder)
      opened = true
      expect(await storage.replace(key, 0, '{}', index)).toBe('ok')
      expect(await storage.delete(key, 1, 1)).toBe('ok')
      const purged = await storage.purgeMarks('k', 2).catch((error: unknown) => String(error))
      expect(purged).toBe(1)
      expect(await storage.replace(key, 0, '{}', index)).toBe('ok')
      expect(calls).toBeGreaterThan(5)
    }
  })

  it('FR-STO10: given two sweeps that purge the same marks, one asleep while the other ends and the ids are used again, when it wakes, then each mark is counted once and every new record is there', async () => {
    const storage = jsonStorage(folder)
    for (let n = 0; n < 5; n++) {
      await storage.replace({ ...key, id: `${n}` }, 0, '"old"', index)
      await storage.delete({ ...key, id: `${n}` }, 1, 1)
    }
    const listed: Promise<number>[] = []
    let slept = false
    const readdirSync = new Proxy(fs.readdirSync, {
      apply(list, self, args) {
        const names: string[] = Reflect.apply(list, self, args)
        // Once it has read one mark, another sweep does everything, and the ids are used again.
        if (!slept && basename(String(args[0])) === 'id=1') {
          slept = true
          listed.push(storage.purgeMarks('k', 2))
          for (let n = 0; n < 5; n++) {
            void storage.replace({ ...key, id: `${n}` }, 0, '"new"', index)
          }
        }
        return names
      },
    })
    const sleeper = jsonStorageOver({ ...fs, readdirSync }, folder)
    const counts = [await sleeper.purgeMarks('k', 2), ...(await Promise.all(listed))]
    expect(counts.reduce((a, b) => a + b, 0)).toBe(5)
    for (let n = 0; n < 5; n++) {
      expect(await storage.read({ ...key, id: `${n}` })).toMatchObject({ body: '"new"' })
    }
  })
})

describe('a process that sleeps twice', () => {
  it('FR-STO10: given the end of a deletion that sleeps twice, while others purge its mark and prepare a new record, when all go on, then the new record is whole or was never there', async () => {
    let met = 0
    for (let first = 1, ended = false; !ended; first++) {
      for (let second = first + 1; !ended; second++) {
        const revision = await halfDeleted(1)
        const deletion = new Actor(folder, 'd', { op: 'delete', revision })
        ended = (await deletion.run(first)) !== undefined
        await ask('sweep', { op: 'purge' })
        const creation = new Actor(folder, 'new', { op: 'replace', revision: 0 })
        await creation.run('renameSync')
        const done = (await deletion.run(second)) !== undefined
        if (!holds(folder, 'text of new')) met++
        expect(await creation.run()).toEqual({ outcome: 'ok' })
        await deletion.run()
        expect(await read()).toMatchObject({ revision: 1 })
        if (done) break
      }
    }
    expect(met).toBeGreaterThan(0)
  }, 30_000)

  it('FR-STO10: given a writer that sleeps before it writes its draft, while others make 12 changes, when it goes on, then its answer is an ordinary conflict', async () => {
    let met = 0
    for (let calls = 1; ; calls++) {
      fresh()
      await ask('first', { op: 'replace', revision: 0 })
      const writer = new Actor(folder, 'late', { op: 'replace', revision: 1 })
      if ((await writer.run(calls)) !== undefined || draftsIn(folder).length > 0) break
      met++
      for (let n = 1; n <= 12; n++) await ask(`${n}`, { op: 'replace', revision: n })
      expect(await writer.run(), `asleep before call ${calls}`).toEqual({ outcome: 'moved' })
    }
    expect(met).toBeGreaterThan(5)
  }, 30_000)
})

describe('what a deletion leaves', () => {
  it('FR-STO10: given a save, a creation or a deletion killed before any of its calls, when the record is deleted, or its deletion repeated, then no file holds a text, drafts included', async () => {
    const asked: readonly (readonly [number, Asked])[] = [
      [1, { op: 'replace', revision: 1 }],
      [9, { op: 'replace', revision: 9 }],
      [3, { op: 'delete', revision: 3 }],
    ]
    for (const [saves, change] of asked) {
      for (let calls = 0, ended = false; !ended; calls++) {
        fresh()
        for (let n = 0; n < saves; n++) await ask(`old-${n}`, { op: 'replace', revision: n })
        ended = (await new Actor(folder, 'dead', change).run(calls)) !== undefined
        const { revision = 0 } = (await read()) ?? {}
        await calm().delete(key, revision, 10)
        expect(await read()).toMatchObject({ deleted: true })
        expect(holds(folder, 'text of'), `${change.op} killed before call ${calls}`).toBe(false)
      }
    }
  }, 30_000)

  it('FR-STO10: given a late writer that takes an old name while a deletion removes the revisions, and dies there, when the deletion ends, then no file holds its text', async () => {
    let met = 0
    for (let calls = 0, ended = false; !ended; calls++) {
      fresh()
      await ask('first', { op: 'replace', revision: 0 })
      const late = new Actor(folder, 'late', { op: 'replace', revision: 1 })
      await late.run('linkSync')
      await ask('other', { op: 'replace', revision: 1 })
      const deletion = new Actor(folder, 'd', { op: 'delete', revision: 2 })
      ended = (await deletion.run(calls)) !== undefined
      await late.run('rmSync')
      const taken = revisionsOf(folder, 'r').map((path) => fs.readFileSync(path, 'utf8'))
      if (taken.some((text) => text.includes('text of late'))) met++
      await deletion.run()
      expect(holds(folder, 'text of'), `the deletion asleep before call ${calls}`).toBe(false)
    }
    expect(met).toBeGreaterThan(0)
  }, 30_000)

  it('FR-STO10: given a deletion killed just after its mark, when a new record takes the id, then no file holds the old text', async () => {
    const revision = await halfDeleted(3)
    expect(holds(folder, textOf('old-2'))).toBe(true)
    expect(await ask('new', { op: 'replace', revision })).toEqual({ outcome: 'ok' })
    expect(holds(folder, 'text of old')).toBe(false)
  })

  it('FR-STO10: given a deletion killed just after its mark, and a purge killed before any of its calls, when the record is read and the purge is repeated, then the old record never shows, no file holds its text and the id is new again', async () => {
    for (let calls = 0, ended = false; !ended; calls++) {
      await halfDeleted(3)
      ended = (await new Actor(folder, 'sweep', { op: 'purge' }).run(calls)) !== undefined
      const held = await read()
      if (held !== undefined) expect(held, `killed before call ${calls}`).toHaveProperty('deleted')
      await ask('again', { op: 'purge' })
      expect(await read()).toBeUndefined()
      expect(holds(folder, 'text of'), `killed before call ${calls}`).toBe(false)
      expect(await ask('new', { op: 'replace', revision: 0 })).toEqual({ outcome: 'ok' })
    }
  }, 30_000)

  it('FR-STO9: given a creation killed before any of its calls, when its drafts are 2 hours old, then the next creation or a purge removes them; after 30 minutes, neither does', async () => {
    let seen = 0
    for (let calls = 0, ended = false; !ended; calls++) {
      for (const [hours, next] of [
        [2, { op: 'replace', revision: 0 }],
        [2, { op: 'purge' }],
        [0.5, { op: 'purge' }],
      ] as const) {
        fresh()
        ended =
          (await new Actor(folder, 'dead', { op: 'replace', revision: 0 }).run(calls)) !== undefined
        if ((await read()) !== undefined || !holds(folder, 'text of dead')) continue
        seen++
        age(hours)
        await ask('next', next)
        expect(holds(folder, 'text of dead'), `${next.op} after ${hours} h`).toBe(hours < 1)
      }
    }
    expect(seen).toBeGreaterThan(2)
  }, 30_000)
})

describe('what a killed process leaves for an erasure', () => {
  it('FR-STO10: given a creation killed before any of its calls, when the record that never existed is deleted, then no file holds its text', async () => {
    let seen = 0
    for (let calls = 0, ended = false; !ended; calls++) {
      fresh()
      ended =
        (await new Actor(folder, 'dead', { op: 'replace', revision: 0 }).run(calls)) !== undefined
      if ((await read()) !== undefined || !holds(folder, 'text of dead')) continue
      seen++
      expect(await calm().delete(key, 0, 1)).toBe('moved')
      expect(holds(folder, 'text of dead'), `killed before call ${calls}`).toBe(false)
    }
    expect(seen).toBeGreaterThan(2)
  })

  it('FR-STO10: given a creation asleep before its record takes its place, when the id is deleted meanwhile, then the creation prepares it again', async () => {
    const creation = new Actor(folder, 'new', { op: 'replace', revision: 0 })
    await creation.run('renameSync')
    expect(await calm().delete(key, 0, 1)).toBe('moved')
    expect(holds(folder, 'text of new')).toBe(false)
    expect(await creation.run()).toEqual({ outcome: 'ok' })
    expect(await read()).toMatchObject({ revision: 1 })
  })

  it('FR-STO10: given a save killed before any of its calls while the record is deleted, when marks of any date are purged 30 minutes, then 2 hours later, then the first purge leaves its draft and the second one leaves no text', async () => {
    let seen = 0
    for (let calls = 0, ended = false; !ended; calls++) {
      fresh()
      await ask('old', { op: 'replace', revision: 0 })
      const dead = new Actor(folder, 'dead', { op: 'replace', revision: 1 })
      // It looked, the record was deleted, and it wrote its draft; then it died.
      ended = (await dead.run(calls)) !== undefined
      if (!ended) await ask('d', { op: 'delete', revision: 1 })
      await dead.run('rmSync')
      const held = await read()
      if (!held || !('deleted' in held) || !holds(folder, 'text of')) continue
      seen++
      age(0.5)
      expect(await calm().purgeMarks('k', 0)).toBe(0)
      expect(holds(folder, 'text of dead')).toBe(true)
      age(2)
      expect(await calm().purgeMarks('k', 0)).toBe(0)
      expect(holds(folder, 'text of'), `asleep before call ${calls}`).toBe(false)
      expect(await read()).toMatchObject({ deleted: true })
    }
    expect(seen).toBeGreaterThan(0)
  })
})

describe('what a power cut could lose', () => {
  it('FR-STO9: given a record that exists and the draft of a dead creation, when it is created again, then deleted, then what the refusal rests on is flushed, and the removal of the draft too', async () => {
    const steps: Step[] = []
    const storage = jsonStorageOver(traced(steps), folder)
    await storage.replace(key, 0, '{}', index)
    const [file = ''] = revisionsOf(folder, 'r')
    steps.length = 0
    expect(await storage.replace(key, 0, '{}', index)).toBe('moved')
    expect(steps).toContainEqual({ call: 'flush', path: dirname(file) })

    fs.rmSync(dirname(dirname(file)), { recursive: true })
    await new Actor(folder, 'dead', { op: 'replace', revision: 0 }).run('renameSync')
    const aside = join(dirname(dirname(dirname(file))), '.id=r')
    steps.length = 0
    expect(await storage.delete(key, 0, 1)).toBe('moved')
    const removed = steps.findLastIndex(({ call, path }) => call === 'remove' && path !== aside)
    const flushed = steps.findLastIndex(({ call, path }) => call === 'flush' && path === aside)
    expect(removed).toBeGreaterThan(-1)
    expect(flushed).toBeGreaterThan(removed)
  })

  it('FR-STO9: given a creation, a change and a deletion, when their calls are recorded, then a file is flushed before it takes its name, what a change rests on before that, every folder above the name before the answer, and the removals of a deletion too', async () => {
    const steps: Step[] = []
    const root = join(folder, 'new', 'store')
    const storage = jsonStorageOver(traced(steps), root)
    expect(steps.filter(({ call }) => call === 'flush').map(({ path }) => path)).toContain(folder)
    const flushed = (from: number, to: number, path: string) =>
      steps.slice(from, to).some((step) => step.call === 'flush' && step.path === path)
    for (const [revision, change] of [
      [0, () => storage.replace(key, 0, '{}', index)],
      [1, () => storage.replace(key, 1, '{}', index)],
      [2, () => storage.delete(key, 2, 1)],
    ] as const) {
      steps.length = 0
      expect(await change()).toBe('ok')
      const at = steps.findIndex(({ call }) => call === 'name')
      const { path, from = '' } = steps[at] ?? { path: '' }
      const written = steps.findLastIndex(({ call }, n) => call === 'write' && n < at)
      const { path: file } = steps[written] ?? { path: '' }
      for (const each of upTo(from, file)) expect(flushed(written, at, each), each).toBe(true)
      if (revision > 0) expect(flushed(0, at, dirname(path)), 'what it rests on').toBe(true)
      for (const each of upTo(root, dirname(path)))
        expect(flushed(at, steps.length, each)).toBe(true)
      const removed = steps.findLastIndex(
        (step) => step.call === 'remove' && /\d\.json$/.test(step.path),
      )
      if (revision === 2) expect(flushed(removed, steps.length, dirname(path))).toBe(true)
    }
    // A purge moves the record away; only then, and once that is durable, it removes its files.
    steps.length = 0
    expect(await storage.purgeMarks('k', 2)).toBe(1)
    const moved = steps.findIndex((step) => step.call === 'name' && !step.path.endsWith('.json'))
    const { path = '', from = '' } = steps[moved] ?? {}
    const removed = steps.findIndex((step) => step.call === 'remove' && step.path.startsWith(path))
    expect(removed).toBeGreaterThan(moved)
    expect(flushed(moved, removed, dirname(from))).toBe(true)
    expect(flushed(0, moved, from)).toBe(true)
  })

  it('FR-STO10: given a disk that fails at any call after the change took its name, when a run is created, taken or deleted, then the storage answers unknown, never an error, and the store recognises its change', async () => {
    for (const revision of [0, 1]) {
      for (const deletes of [false, true]) {
        if (revision === 0 && deletes) continue
        for (let late = 1, failed = true; failed; late++) {
          fresh()
          if (revision === 1) await calm().replace(key, 0, '"old"', index)
          failed = false
          let after = -1
          const files = new Proxy(fs, {
            get(target, name) {
              const call: unknown = Reflect.get(target, name)
              if (typeof call !== 'function') return call
              return (...args: readonly unknown[]) => {
                if (after >= 0 && ++after === late) {
                  failed = true
                  throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' })
                }
                const result: unknown = Reflect.apply(call, target, args)
                const names = name === 'linkSync' || name === 'renameSync'
                if (names && String(args[1]).includes('id=r')) after = Math.max(after, 0)
                return result
              }
            },
          })
          const storage = jsonStorageOver(files, folder)
          const done = deletes
            ? storage.delete(key, revision, 1)
            : storage.replace(key, revision, '"new"', index)
          const outcome = await done.catch(String)
          if (!failed) expect(outcome).toBe('ok')
          else expect(['ok', 'unknown']).toContain(outcome)
          expect(await read()).toMatchObject(deletes ? { deleted: true } : { body: '"new"' })
        }
      }
    }
  }, 30_000)
})

describe('what is not a record', () => {
  it('FR-STO21: given files and folders that lugos did not write at each level, when records are listed, read, saved and purged, then they are ignored', async () => {
    const storage = jsonStorage(folder)
    const { approvals } = openStores(storage)
    await approvals.put(requestOf('request-1'))
    await storage.replace(key, 0, '{}', index)
    await storage.delete(key, 1, 1)
    for (const path of new Set([
      folder,
      ...pathsIn(folder).filter((each) => fs.statSync(each).isDirectory()),
    ])) {
      fs.writeFileSync(join(path, '.DS_Store'), 'not ours')
      fs.writeFileSync(join(path, 'notes.txt'), 'not ours')
      fs.mkdirSync(join(path, 'copy of things'))
      if (basename(path) === 'id=request-1') {
        fs.cpSync(path, join(dirname(path), 'copy of a record'), { recursive: true })
      }
    }
    const pending = await approvals.pendingFor({}).catch(String)
    expect(pending).toEqual([requestOf('request-1')])
    expect(await storage.find('approval', {}, { limit: 9 })).toMatchObject({ damaged: [] })
    expect(await approvals.put(requestOf('request-2'))).toMatchObject({ kind: 'ok' })
    const answer = { status: 'approved', answeredBy: 'ana' } as const
    expect(await approvals.answer('request-1', 0, answer)).toMatchObject({ kind: 'ok' })
    expect(await storage.purgeMarks('k', 2)).toBe(1)
    expect(await storage.read(key)).toBeUndefined()
    expect(await storage.replace(key, 0, '{}', index)).toBe('ok')
  })

  it('FR-STO21: given a damaged record, its id short or 1,000 bytes long, when it is listed, then its key and its revision are given, and it can be deleted with them, its older text included', async () => {
    for (const id of ['r é', 'x'.repeat(1_000)]) {
      fresh()
      const storage = jsonStorage(folder)
      const long = { kind: 'k', tenant: 'T', id }
      await storage.replace(long, 0, '"a text"', index)
      await storage.replace(long, 1, '"a text"', index)
      const [last = ''] = pathsIn(folder).filter((path) => basename(path) === '2.json')
      fs.writeFileSync(last, '"a text')
      const { damaged } = await storage.find('k', { tenant: 'T' }, { limit: 1 })
      expect(damaged).toMatchObject([{ key: long, revision: 2 }])
      expect(await storage.delete(long, 1, 1)).toBe('moved')
      expect(await storage.delete(long, 2, 1)).toBe('ok')
      expect(await storage.read(long)).toEqual({ revision: 3, deleted: true })
      expect(holds(folder, 'a text')).toBe(false)
    }
  })

  it('FR-STO21: given a record that another program wrote again, its JSON in another form, when it is read or listed, then it is damaged, never half read', async () => {
    const storage = jsonStorage(folder)
    await storage.replace(key, 0, '{"a": 1}', index)
    const [file = ''] = pathsIn(folder).filter((path) => basename(path) === '1.json')
    const held: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
    for (const space of [0, 2]) {
      fs.writeFileSync(file, JSON.stringify(held, undefined, space))
      await expect(storage.read(key)).rejects.toMatchObject({ key, revision: 1 })
      for (const bodies of [true, false]) {
        expect(await storage.find('k', {}, { limit: 1, bodies })).toMatchObject({
          found: [],
          damaged: [{ key, revision: 1 }],
        })
      }
    }
  })

  it('FR-STO21: given a damaged record, when the marks are purged, then it is not counted and stays, for a person', async () => {
    const storage = jsonStorage(folder)
    await storage.replace(key, 0, '{}', index)
    await storage.delete(key, 1, 1)
    const [last = ''] = revisionsOf(folder, 'r').slice(-1)
    fs.writeFileSync(last, 'half')
    expect(await storage.purgeMarks('k', 2)).toBe(0)
    expect((await storage.find('k', {}, { limit: 1 })).damaged).toMatchObject([{ revision: 2 }])
  })

  it('FR-STO21: given a record whose files a person removed, its folder left, when it is listed, read, saved, created or deleted, then each says that it is damaged and gives its key', async () => {
    const storage = jsonStorage(folder)
    await storage.replace(key, 0, '{}', index)
    for (const file of revisionsOf(folder, 'r')) fs.rmSync(file)
    const damaged = { file: 'kind=k/no-tenant/id=r', revision: 0, key }
    expect((await storage.find('k', {}, { limit: 1 })).damaged).toEqual([damaged])
    for (const act of [
      () => storage.read(key),
      () => storage.replace(key, 0, '{}', index),
      () => storage.replace(key, 1, '{}', index),
      () => storage.delete(key, 1, 1),
    ]) {
      const error = await act().catch((thrown: unknown) => thrown)
      expect(error).toBeInstanceOf(StoreDamaged)
      expect(error).toMatchObject(damaged)
    }
  })

  it('FR-STO21: given a record of 1 MB, when records are listed without their bodies, then its body is not read', async () => {
    await jsonStorage(folder).replace(key, 0, JSON.stringify('x'.repeat(1_000_000)), index)
    let bytes = 0
    const files: Files = {
      ...fs,
      readFileSync: new Proxy(fs.readFileSync, {
        apply(whole, self, args) {
          const text = Reflect.apply(whole, self, args)
          bytes += text.length
          return text
        },
      }),
    }
    const { found } = await jsonStorageOver(files, folder).find('k', {}, { limit: 1 })
    expect(found).toEqual([{ key, revision: 1, index }])
    expect(bytes).toBeLessThan(100_000)
  })

  it('FR-STO9: given a body that is not JSON, or a date that is no number, when a record is saved, then it is refused and nothing is written', async () => {
    const storage = jsonStorage(folder)
    for (const body of ['', '{', 'undefined', '1}\n{']) {
      await expect(storage.replace(key, 0, body, index), body).rejects.toMatchObject({
        code: 'config_invalid',
      })
    }
    for (const date of [Number.NaN, Number.POSITIVE_INFINITY]) {
      const wrong = storage.replace(key, 0, '{}', { ...index, updatedAt: date })
      await expect(wrong).rejects.toMatchObject({ code: 'config_invalid' })
      await expect(storage.delete(key, 1, date)).rejects.toMatchObject({ code: 'config_invalid' })
    }
    expect(pathsIn(folder)).toEqual([])
  })

  it('FR-STO6: given a folder of another user, or of root, when the storage opens, then it refuses the first one, says why and what to do, and takes the second', () => {
    // Root in a container of the gate: an ordinary user here.
    const { getuid } = process
    process.getuid = () => 1_234
    const ownedBy = (uid: number): Files => ({
      ...fs,
      statSync: new Proxy(fs.statSync, {
        apply: (stat, self, args) => Object.assign(Reflect.apply(stat, self, args), { uid }),
      }),
    })
    try {
      expect(() => jsonStorageOver(ownedBy(5_678), folder)).toThrow(
        /belongs to another user.*forge an answer.*give another one/,
      )
      expect(fs.readdirSync(folder)).toEqual([])
      for (const uid of [1_234, 0]) {
        expect(() => jsonStorageOver(ownedBy(uid), folder), `${uid}`).not.toThrow()
      }
    } finally {
      if (getuid) process.getuid = getuid
    }
  })

  it('FR-STO8: given an id of 1,000 bytes, when it is stored, then its folder has the whole SHA-256 of the id', async () => {
    const id = 'x'.repeat(1_000)
    await jsonStorage(folder).replace({ kind: 'k', id }, 0, '{}', index)
    const hash = createHash('sha256').update(id).digest('hex')
    expect(fs.readdirSync(join(folder, 'kind=k', 'no-tenant'))).toEqual([`id-sha256=${hash}`])
  })

  it('FR-STO6: given a folder where others can write, or that holds a link in the place of ours, when the storage opens, then it refuses, says why and what to do, and writes nothing', () => {
    for (const mode of [0o777, 0o770, 0o722]) {
      fs.chmodSync(folder, mode)
      expect(() => jsonStorage(folder), mode.toString(8)).toThrow(/others can write.*chmod go-w/)
    }
    fs.chmodSync(folder, 0o700)
    fs.symlinkSync(tmpdir(), join(folder, 'kind=run'))
    expect(() => jsonStorage(folder)).toThrow(/kind=run is a link/)
    expect(fs.readdirSync(folder)).toEqual(['kind=run'])
  })
})

describe('the rules over any storage', () => {
  it('FR-STO10: given ids in sequence that start again with each process, when a change of the second one is lost, then it is not taken for the change of the first', async () => {
    const storage = memoryStorage()
    const ids = () => {
      let n = 0
      return { next: () => `change-${n++}` }
    }
    await openStores(storage, { ids: ids() }).approvals.put(requestOf('request-1'))
    const losing = { ...storage, replace: async () => 'unknown' as const }
    const second = openStores(losing, { ids: ids() }).approvals
    const answer = { status: 'approved', answeredBy: 'ana' } as const
    await expect(second.answer('request-1', 0, answer)).rejects.toBeInstanceOf(StoreUnknownOutcome)
  })

  it('FR-STO2: given a run with labels, a date of creation and a field of a later version, when a store changes it, then all are kept, and the date of the change is the clock’s', async () => {
    const storage = memoryStorage()
    const at = (now: number) => openStores(storage, { clock: { now: () => now } }).runs
    await at(5).create(runOf('run-1'))
    const runKey = { kind: 'run', id: 'run-1' }
    const held = await storage.read(runKey)
    if (held === undefined || 'deleted' in held) throw new Error('the run is there')
    expect(held.index).toMatchObject({ createdAt: 5, updatedAt: 5 })
    const later = JSON.stringify({ ...JSON.parse(held.body), later: 'kept' })
    await storage.replace(runKey, 1, later, { ...held.index, labels: { subject: 'ana' } })
    await at(9).acquire('run-1', 0, { owner: 'p1', expiresAt: 20 }, 9)
    const { found } = await storage.find('run', {}, { limit: 1, bodies: true })
    expect(JSON.parse(found[0]?.body ?? '')).toMatchObject({ later: 'kept' })
    expect(found[0]?.index).toMatchObject({
      labels: { subject: 'ana' },
      createdAt: 5,
      updatedAt: 9,
    })
  })
})

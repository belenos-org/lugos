// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// What the other processes do while one is paused (FR-STO10), or a process that dies inside a save
// (FR-STO9): `<runtime> others.ts <what> <folder> <count>` on the run and the request of the test.
import * as fs from 'node:fs'
import { jsonStorage, openStores } from '../../src/index.ts'
import { type Files, jsonStorageOver } from '../../src/runtime/json-storage.ts'
import { stateOf } from './records.ts'

const [what = '', folder = '', count = '0'] = process.argv.slice(2)
const key = { kind: 'approval-run', id: 'run-1' }

/** The file system of a process that dies just before its n-th call. */
function dyingAt(n: number): Files {
  let calls = 0
  const count = () => {
    if (++calls === n) {
      process.kill(process.pid, 'SIGKILL')
      for (;;) {}
    }
  }
  return new Proxy(fs, {
    get(target, name) {
      const call: unknown = Reflect.get(target, name)
      if (typeof call !== 'function') return call
      return (...args: readonly unknown[]) => {
        count()
        return Reflect.apply(call, target, args)
      }
    },
  })
}

if (what === 'save') {
  const { approvals } = openStores(jsonStorage(folder))
  for (let n = 0; n < Number(count); n++) await approvals.saveRun('run-1', stateOf('run-1', `${n}`))
} else if (what === 'purge' || what === 'delete') {
  const storage = jsonStorage(folder)
  const held = await storage.read(key)
  await storage.delete(key, held?.revision ?? 0, 10)
  if (what === 'purge') await storage.purgeMarks(key.kind, 11)
} else if (what === 'die in a save' || what === 'die in a deletion') {
  const storage = jsonStorageOver(dyingAt(Number(count)), folder)
  const held = await storage.read(key)
  const revision = held?.revision ?? 0
  const index = { status: 'waiting', labels: {}, createdAt: 1, updatedAt: 2 }
  if (what === 'die in a deletion') await storage.delete(key, revision, 10)
  else await storage.replace(key, revision, '{"after":true}', index)
} else throw new Error(`no part named ${what}`)

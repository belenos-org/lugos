// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The storages that the campaign of FR-STO3 to FR-STO5 runs on, by name, and their raw records:
// what a person would find on the disk, read without the store.
import * as fs from 'node:fs'
import { join } from 'node:path'
import { type ChangeOutcome, jsonStorage, type RecordStorage } from '../../src/index.ts'
import { type Files, jsonStorageOver } from '../../src/runtime/json-storage.ts'
import { FAULTS, fileStorage } from './file-storage.ts'

/** Each shipped storage, which must pass; M24 T3 adds SQLite and PostgreSQL. */
export const SHIPPED = ['json'] as const
/** Storages broken on purpose that only the death of a process shows. */
export const DEADLY = ['json that answers before it writes', 'json written in place'] as const

const wait = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

/** A JSON storage that says `ok`, then writes: what dies in between was acknowledged. */
function early(folder: string): RecordStorage {
  const storage = jsonStorage(folder)
  let last: Promise<unknown> = Promise.resolve()
  const later = async (
    key: Parameters<RecordStorage['read']>[0],
    revision: number,
    write: () => Promise<ChangeOutcome>,
  ) => {
    await last
    if (((await storage.read(key))?.revision ?? 0) !== revision) return 'moved'
    last = new Promise((resolve) => setTimeout(resolve, 5)).then(write)
    return 'ok'
  }
  return {
    ...storage,
    read: async (key) => {
      await last
      return storage.read(key)
    },
    replace: (key, revision, body, index) =>
      later(key, revision, () => storage.replace(key, revision, body, index)),
  }
}

/** A JSON storage that writes under the final name, in two steps, with `midway` between them. */
const inPlace = (midway: () => void): Files => ({
  ...fs,
  linkSync(from, to) {
    const text = fs.readFileSync(from, 'utf8')
    const opened = fs.openSync(to, 'wx', 0o600)
    fs.writeSync(opened, text.slice(0, text.length / 2))
    midway()
    wait(3)
    fs.writeSync(opened, text.slice(text.length / 2))
    fs.closeSync(opened)
  },
})

/** Opens the storage `name` in `folder`; the one that writes in place calls `midway` in a write. */
export function storageOf(name: string, folder: string, midway = () => {}): RecordStorage {
  if (name === 'json') return jsonStorage(folder)
  if (name === 'json that answers before it writes') return early(folder)
  if (name === 'json written in place') return jsonStorageOver(inPlace(midway), folder)
  const variant = FAULTS.find((fault) => fault === name)
  if (name === 'none' || name === 'doubtful') return fileStorage(folder, name)
  if (variant === undefined) throw new Error(`no storage named ${name}`)
  return fileStorage(folder, variant)
}

/** A record as the disk holds it. */
export type Raw = { readonly kind: string; readonly id: string; readonly record: unknown }

type Whole = { readonly record?: unknown }
function readRaw(path: string) {
  const text = fs.readFileSync(path, 'utf8')
  const { key, revision, body }: { key: Raw; revision: number; body?: Whole | string } =
    JSON.parse(text)
  const { record }: Whole = typeof body === 'string' ? JSON.parse(body) : (body ?? {})
  return { key, revision, record }
}

/**
 * Every record of a JSON storage in `folder`, read from its files, without `record` for a deleted
 * one; throws on one that is not whole, old revisions included.
 */
export function rawRecords(folder: string): Raw[] {
  const newest = new Map<string, { revision: number; raw: Raw }>()
  for (const path of fs.readdirSync(folder, { recursive: true, encoding: 'utf8' })) {
    // A name that starts with a dot is a draft, or a folder where a creation or a purge works.
    if (!path.endsWith('.json') || path.split('/').some((name) => name.startsWith('.'))) continue
    const held = readRaw(join(folder, path))
    const { kind, id } = held.key
    const name = JSON.stringify([kind, id])
    if ((newest.get(name)?.revision ?? 0) < held.revision) {
      newest.set(name, { revision: held.revision, raw: { kind, id, record: held.record } })
    }
  }
  return [...newest.values()].map(({ raw }) => raw)
}

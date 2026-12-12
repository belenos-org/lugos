// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A `RecordStorage` in files that several processes share, and the storages broken on purpose of
// FR-STO1: each is the right one with one fault planted. One file per record, changed under a lock
// file and replaced by a rename. Tests only: a process that dies here keeps its lock.
import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import type { ChangeOutcome, RecordKey, RecordStorage } from '../../src/index.ts'
import { type Kept, nameOf, select } from './select.ts'

/** The storages broken on purpose, by the fault each one holds. */
export const FAULTS = [
  'look-then-write',
  'revision ignored',
  'index not updated',
  'order lost',
  'stale read',
  'accepted change reported as refused',
  'purged record that comes back',
] as const
export type Fault = (typeof FAULTS)[number]
/** A right storage that, one time in four, cannot tell whether its change is done. */
export type Variant = Fault | 'doubtful' | 'none'

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const codeOf = (error: unknown) =>
  error instanceof Error && 'code' in error ? String(error.code) : ''

export function fileStorage(root: string, variant: Variant = 'none'): RecordStorage {
  mkdirSync(root, { recursive: true })
  const fileOf = (key: RecordKey) =>
    join(root, `${createHash('sha256').update(nameOf(key)).digest('hex')}.json`)
  const load = (file: string): Kept | undefined => {
    try {
      return JSON.parse(readFileSync(file, 'utf8'))
    } catch (error) {
      if (codeOf(error) === 'ENOENT') return undefined
      throw error
    }
  }
  const save = (file: string, next: Kept) => {
    const draft = `${file}.${randomUUID()}`
    writeFileSync(draft, JSON.stringify(next))
    renameSync(draft, file)
  }
  const locked = async <Result>(file: string, change: () => Result): Promise<Result> => {
    for (let attempt = 0; ; attempt++) {
      try {
        closeSync(openSync(`${file}.lock`, 'wx'))
        break
      } catch (error) {
        if (codeOf(error) !== 'EEXIST' || attempt === 20_000) throw error
        await pause(1)
      }
    }
    try {
      return change()
    } finally {
      rmSync(`${file}.lock`)
    }
  }
  let turn = 0

  const write = async (
    key: RecordKey,
    revision: number,
    next: (held: Kept | undefined) => Kept | undefined,
  ): Promise<ChangeOutcome> => {
    const file = fileOf(key)
    const decide = (): ChangeOutcome => {
      const held = load(file)
      if (variant !== 'revision ignored' && (held?.revision ?? 0) !== revision) return 'moved'
      const changed = next(held)
      if (changed === undefined) return 'moved'
      save(file, changed)
      return 'ok'
    }
    if (variant === 'look-then-write') {
      const held = load(file)
      if ((held?.revision ?? 0) !== revision) return 'moved'
      const changed = next(held)
      if (changed === undefined) return 'moved'
      await pause(1)
      save(file, changed)
      return 'ok'
    }
    if (variant === 'doubtful' && ++turn % 4 === 0) {
      if (turn % 8 === 0) await locked(file, decide)
      return 'unknown'
    }
    const outcome = await locked(file, decide)
    if (variant === 'accepted change reported as refused' && outcome === 'ok') {
      // It looks whether its change is still the last one, and takes another for a refusal.
      await pause(4)
      if (load(file)?.revision !== revision + 1) return 'moved'
    }
    return outcome
  }

  /** What `stale read` remembers of each record, for three more reads. */
  const seen = new Map<string, { held: Kept | undefined; left: number }>()
  const look = (file: string): Kept | undefined => {
    if (variant !== 'stale read') return load(file)
    const known = seen.get(file)
    if (known !== undefined && known.left > 0) {
      known.left--
      return known.held
    }
    const held = load(file)
    seen.set(file, { held, left: 3 })
    return held
  }

  const records = () =>
    readdirSync(root)
      .filter((name) => name.endsWith('.json'))
      .flatMap((name) => load(join(root, name)) ?? [])

  return {
    async read(key) {
      const held = look(fileOf(key))
      if (held === undefined) return undefined
      const { revision } = held
      return 'index' in held
        ? { revision, index: held.index, body: held.body }
        : { revision, deleted: true }
    },
    async replace(key, revision, body, index) {
      const outcome = await write(key, revision, (held) => ({
        key,
        revision: revision + 1,
        index: variant === 'index not updated' && held && 'index' in held ? held.index : index,
        body,
      }))
      seen.delete(fileOf(key))
      return outcome
    },
    async delete(key, revision, at) {
      const outcome = await write(key, revision, (held) =>
        held && 'index' in held ? { key, revision: revision + 1, deletedAt: at } : undefined,
      )
      if (variant === 'purged record that comes back' && outcome === 'ok') rmSync(fileOf(key))
      seen.delete(fileOf(key))
      return outcome
    },
    async find(kind, query, options) {
      const page = select(records(), kind, query, options)
      return variant === 'order lost' ? { ...page, found: page.found.toReversed() } : page
    },
    async purgeMarks(kind, before) {
      const old = records().filter(
        (held) => held.key.kind === kind && 'deletedAt' in held && held.deletedAt < before,
      )
      for (const { key } of old) rmSync(fileOf(key))
      return old.length
    },
  }
}

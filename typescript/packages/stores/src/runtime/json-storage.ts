// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Records in JSON files, with the standard library only (ADR 0030, section 12; plan.md, M24).
//
//   <root>/kind=run/no-tenant/id=run-1/12.json     the 12th revision of a record
//   <root>/kind=run/tenant=acme/id=run-1/.x.draft  a save under way, or left by a dead process
//
// A revision is a name, taken with link(2), which fails when the name exists: that is the
// compare-and-set. The newest name is the record; a few older ones stay, for readers and writers
// that started from them. Every call is synchronous, so one process never interleaves two saves.
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { LugosConfigError } from '@lugos/core'
import { StoreDamaged } from '../domain/errors.ts'
import type { ChangeOutcome, RecordIndex, RecordKey, RecordStorage } from '../ports/storage.ts'
import { randomIds } from './ambient.ts'
import { checkName, pageOf } from './select.ts'

/** The calls to the file system: a test makes one fail, or ends the process between two. */
export type Files = Pick<
  typeof fs,
  | 'closeSync'
  | 'fstatSync'
  | 'fsyncSync'
  | 'linkSync'
  | 'mkdirSync'
  | 'openSync'
  | 'readdirSync'
  | 'readFileSync'
  | 'rmdirSync'
  | 'rmSync'
  | 'statSync'
  | 'writeSync'
>

/** How many revisions of a record stay. With one, a reader could find none. */
const KEPT = 8
/** The age at which a draft is a dead process's, and how often a reader looks again. */
const HOUR = 3_600_000
const LOOKS = 50
/** The longest name given to a folder; a longer id is stored under its hash. */
const LONGEST = 200

type Held = { readonly key: RecordKey; readonly revision: number } & (
  | { readonly index: RecordIndex; readonly body: string }
  | { readonly deletedAt: number }
)

const codeOf = (error: unknown) =>
  error instanceof Error && 'code' in error ? String(error.code) : ''
/** What `act` gives, or undefined when its file or its folder is not there. */
function unlessMissing<Result>(act: () => Result): Result | undefined {
  try {
    return act()
  } catch (error) {
    if (codeOf(error) !== 'ENOENT') throw error
    return undefined
  }
}
const revisionFile = (revision: number) => `${revision}.json`

/** A folder name that keeps texts apart where case does not count, and that a person can read. */
function folderName(label: string, text: string): string {
  checkName(label, text)
  const name = [...Buffer.from(text)]
    .map((byte) => {
      const char = String.fromCharCode(byte)
      return /[a-z0-9_-]/.test(char) ? char : `%${byte.toString(16).padStart(2, '0')}`
    })
    .join('')
  if (name.length <= LONGEST) return `${label}=${name}`
  return `${label}-sha256=${createHash('sha256').update(text).digest('hex')}`
}

/**
 * Keeps records in JSON files under `folder`, for the processes of one machine. Opening creates the
 * folder, readable by its owner only, and fails where the file system has no hard links. Each call
 * blocks the process while the disk works. Files hold what the records hold, in clear.
 */
export const jsonStorage = (folder: string): RecordStorage => jsonStorageOver(fs, folder)

export function jsonStorageOver(files: Files, folder: string): RecordStorage {
  const root = resolve(folder)

  const flush = (path: string) => {
    const opened = files.openSync(path, 'r')
    try {
      files.fsyncSync(opened)
    } finally {
      files.closeSync(opened)
    }
  }
  /** Flushes `path` and each folder above it, up to `top`. */
  const flushUp = (path: string, top: string) => {
    flush(path)
    if (path !== top && path !== dirname(path)) flushUp(dirname(path), top)
  }
  /** Writes a new file, flushed; returns its date, by the clock of the file system. */
  const draft = (path: string, text: string): number => {
    const opened = files.openSync(path, 'wx', 0o600)
    try {
      const bytes = Buffer.from(text)
      for (let at = 0; at < bytes.length; ) {
        const written = files.writeSync(opened, bytes, at, bytes.length - at)
        if (written === 0) throw new Error(`the disk takes no more of ${path}`)
        at += written
      }
      files.fsyncSync(opened)
      return files.fstatSync(opened).mtimeMs
    } finally {
      files.closeSync(opened)
    }
  }
  const remove = (path: string) => files.rmSync(path, { force: true })
  const draftIn = (place: string) => join(place, `.${randomIds.next()}.draft`)
  const namesIn = (place: string) => unlessMissing(() => files.readdirSync(place))

  const kindFolder = (kind: string) => join(root, folderName('kind', kind))
  const partition = (kind: string, tenant: string | undefined) =>
    join(kindFolder(kind), tenant === undefined ? 'no-tenant' : folderName('tenant', tenant))
  const folderOf = ({ kind, tenant, id }: RecordKey) =>
    join(partition(kind, tenant), folderName('id', id))

  /** The revisions and the drafts in a record's folder, or undefined when there is no folder. */
  const look = (place: string) => {
    const names = namesIn(place)
    return (
      names && {
        revisions: names
          .filter((name) => /^[1-9]\d*\.json$/.test(name))
          .map((name) => Number.parseInt(name, 10))
          .sort((a, b) => a - b),
        drafts: names.filter((name) => name.startsWith('.')).map((name) => join(place, name)),
      }
    )
  }

  /** The text of a revision: JSON, with the body as given on the lines between the first and last. */
  const textOf = (held: Held) => {
    if (!('body' in held)) return `${JSON.stringify(held)}\n`
    const { body, ...head } = held
    return `${JSON.stringify(head).slice(0, -1)},"body":\n${body}\n}\n`
  }
  const parse = (place: string, revision: number, text: string): Held => {
    try {
      const held: Held = JSON.parse(text)
      if (held.revision === revision && folderOf(held.key) === place) {
        if ('deletedAt' in held) return held
        const start = text.indexOf('"body":\n') + '"body":\n'.length
        if (start === text.indexOf('\n') + 1 && text.endsWith('\n}\n')) {
          const body = text.slice(start, -'\n}\n'.length)
          return { key: held.key, revision, index: held.index, body }
        }
      }
    } catch {}
    throw new StoreDamaged(relative(root, join(place, revisionFile(revision))))
  }
  /** The newest revision. A damaged one is an error, never an older state in silence. */
  const newest = (place: string): Held | undefined => {
    let seenEmpty = false
    for (let turn = 0; turn < LOOKS; turn++) {
      const seen = look(place)
      const revision = seen?.revisions.at(-1)
      if (revision === undefined) {
        // A folder without revision: a creation under way, or a listing that missed them.
        if (seen === undefined || seenEmpty) return undefined
        seenEmpty = true
        continue
      }
      const file = join(place, revisionFile(revision))
      const text = unlessMissing(() => files.readFileSync(file, 'utf8'))
      // Missing: it was removed since the listing, because there are newer ones.
      if (text !== undefined) return parse(place, revision, text)
    }
    throw new StoreDamaged(relative(root, place))
  }
  /** The newest revisions in a partition; the names of the damaged ones go to `damaged`. */
  const newestIn = (folder: string, damaged: string[]): Held[] =>
    (namesIn(folder) ?? []).flatMap((name) => {
      try {
        return newest(join(folder, name)) ?? []
      } catch (error) {
        if (!(error instanceof StoreDamaged)) throw error
        damaged.push(error.file)
        return []
      }
    })

  /**
   * Removes every revision before `revision`, and every draft. Twice: a writer that looked just
   * before the first pass can take an old name during it, but has no draft left after it.
   */
  const erase = (place: string, revision: number) => {
    for (let pass = 0; pass < 2; pass++) {
      const { revisions = [], drafts = [] } = look(place) ?? {}
      for (const old of revisions) if (old < revision) remove(join(place, revisionFile(old)))
      for (const left of drafts) remove(left)
    }
  }

  /** Writes `held` as the revision after the one it starts from. */
  function save(held: Held): ChangeOutcome {
    const place = folderOf(held.key)
    const from = held.revision - 1
    const mine = join(place, revisionFile(held.revision))
    const isMark = (revision: number) =>
      !unlessMissing(() =>
        files.readFileSync(join(place, revisionFile(revision)), 'utf8'),
      )?.includes('"body":\n')
    /** Whether the record still holds what this change starts from: for a creation, nothing. */
    const starts = (revisions: readonly number[]) =>
      from === 0
        ? !revisions.some((revision) => revision !== held.revision && isMark(revision))
        : revisions.includes(from)
    /** Takes the name; gives the date of the file, or undefined when the record has moved. */
    const take = (): number | undefined => {
      for (let turn = 0; turn < LOOKS; turn++) {
        const path = draftIn(place)
        try {
          if (from === 0) files.mkdirSync(place, { recursive: true, mode: 0o700 })
          const { revisions = [] } = look(place) ?? {}
          if (from === 0 ? revisions.length > 0 : !starts(revisions)) return undefined
          // What this change rests on must survive a power cut too.
          flush(place)
          const date = draft(path, textOf(held))
          // Again, just before: a purge removes a revision before the mark that replaces it.
          if (from > 0 && !starts(look(place)?.revisions ?? [])) return undefined
          files.linkSync(path, mine)
          return date
        } catch (error) {
          if (codeOf(error) === 'EEXIST') return undefined
          // A process that finishes a deletion removed the draft, or the folder: look again.
          if (codeOf(error) !== 'ENOENT') throw error
        } finally {
          remove(path)
        }
      }
      throw new Error(`the drafts of ${place} disappear`)
    }
    const date = take()
    if (date === undefined) return 'moved'
    // Missing: the record was purged since.
    unlessMissing(() => flushUp(place, root))
    // The change is named. If this process slept before, its name may be one that was used, then
    // removed: nobody can tell, unless the record still holds what it started from.
    const seen = look(place)
    const last = seen?.revisions.at(-1) ?? 0
    if (!seen || !starts(seen.revisions) || last >= held.revision + KEPT) {
      // A mark that is alone stays: another process finished this deletion.
      if ('body' in held || seen?.revisions[0] !== held.revision) remove(mine)
      return 'unknown'
    }
    if ('deletedAt' in held) {
      erase(place, held.revision)
      unlessMissing(() => flush(place))
      return 'ok'
    }
    for (const old of seen.revisions) {
      // Oldest first: a revision goes only after the one it started from.
      if (old <= last - KEPT) remove(join(place, revisionFile(old)))
    }
    for (const left of seen.drafts) {
      const stat = files.statSync(left, { throwIfNoEntry: false })
      if (stat !== undefined && stat.mtimeMs < date - HOUR) remove(left)
    }
    return 'ok'
  }

  try {
    const made = files.mkdirSync(root, { recursive: true, mode: 0o700 })
    if (made !== undefined) flushUp(root, dirname(made))
    const path = draftIn(root)
    try {
      draft(path, '')
      files.linkSync(path, `${path}.link`)
    } finally {
      remove(path)
      remove(`${path}.link`)
    }
  } catch (error) {
    throw new LugosConfigError(
      `cannot keep records in ${root}, which must be a folder that this user can write, on a file system with hard links; give another one, openStores(jsonStorage(folder)): ${error}`,
    )
  }

  return {
    async read(key) {
      const held = newest(folderOf(key))
      if (held === undefined) return undefined
      const { revision } = held
      return 'body' in held
        ? { revision, index: held.index, body: held.body }
        : { revision, deleted: true }
    },
    replace: async (key, revision, body, index) =>
      save({ key, revision: revision + 1, index, body }),
    async delete(key, revision, at) {
      const held = newest(folderOf(key))
      if (held === undefined || held.revision !== revision) return 'moved'
      if ('body' in held) return save({ key, revision: revision + 1, deletedAt: at })
      // Over a mark: finishes what a process killed during the deletion left.
      erase(folderOf(key), revision)
      return 'moved'
    },
    async find(kind, query, options) {
      const damaged: string[] = []
      const records = newestIn(partition(kind, query.tenant), damaged).flatMap((held) =>
        'body' in held ? [held] : [],
      )
      const page = pageOf(records, query, JSON.stringify([kind, query]), options)
      return { ...page, damaged: options.cursor === undefined ? damaged.sort() : [] }
    },
    async purgeMarks(kind, before) {
      const tenants = (namesIn(kindFolder(kind)) ?? []).map((name) => join(kindFolder(kind), name))
      const old = tenants
        .flatMap((folder) => newestIn(folder, []))
        .filter((held) => 'deletedAt' in held && held.deletedAt < before)
      for (const { key, revision } of old) {
        const place = folderOf(key)
        // The mark goes last: until then, its name refuses a late save.
        erase(place, revision)
        remove(join(place, revisionFile(revision)))
        try {
          files.rmdirSync(place)
        } catch (error) {
          // Used again meanwhile, or purged by another process.
          if (!['ENOTEMPTY', 'ENOENT'].includes(codeOf(error))) throw error
        }
      }
      return old.length
    },
  }
}

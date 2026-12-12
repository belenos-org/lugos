// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Records in JSON files, with the standard library only (ADR 0030, section 12; plan.md, M24).
//
//   <root>/kind=run/no-tenant/id=run-1/gen-<random>/12.json    the 12th revision of a record
//   <root>/kind=run/tenant=acme/.id=run-1/…                    what a creation or a purge prepares
//
// - A change takes the next name with link(2), which fails when it exists: the compare-and-set.
//   The newest name is the record; a few older ones stay, for readers that started from them.
// - A record lives in one generation, a folder under a random name. Its creation is prepared aside
//   and put in place by one rename(2), which fails when another is there. A purge takes the next
//   name too, as a change does, then moves the generation away. So a file name is never used again
//   by a newer record, and a process that wakes up late can remove nothing of it. Inside one
//   generation, a late writer can take the name of an old revision that was removed: it sees that
//   nothing follows its change, removes it and answers `unknown`.
// - Each revision names the change it started from: a writer recognises its own by the next one.
// Every call is synchronous, so one process never interleaves two changes.
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { type IdGen, LugosConfigError } from '@lugos/core'
import { StoreDamaged } from '../domain/errors.ts'
import type {
  ChangeOutcome,
  DamagedRecord,
  RecordIndex,
  RecordKey,
  RecordStorage,
} from '../ports/storage.ts'
import { currentUser, randomIds, systemClock } from './ambient.ts'
import { checkName, pageOf } from './select.ts'

/** The calls to the file system: a test makes one fail, or ends the process between two. */
export type Files = Pick<
  typeof fs,
  | 'closeSync'
  | 'fstatSync'
  | 'fsyncSync'
  | 'linkSync'
  | 'lstatSync'
  | 'mkdirSync'
  | 'openSync'
  | 'readdirSync'
  | 'readFileSync'
  | 'readSync'
  | 'renameSync'
  | 'rmdirSync'
  | 'rmSync'
  | 'statSync'
  | 'writeSync'
>

/** How many revisions of a record stay. With one, a reader could find none. */
const KEPT = 8
/** The age at which a draft is a dead process's, and how often a process looks again. */
const HOUR = 3_600_000
const LOOKS = 50
/** The longest name given to a folder; a longer id is stored under its hash. */
const LONGEST = 200
const RECORD = /^id(?:-sha256)?=/

/** The content of a revision: a record, the mark of a deletion, or the end of the generation. */
type Content =
  | { readonly index: RecordIndex; readonly body: string }
  | { readonly deletedAt: number }
  | { readonly purged: true }
type Held = Content & {
  readonly key: RecordKey
  readonly revision: number
  /** The name of this change, and of the one it started from. */
  readonly change: string
  readonly after?: string
}

const codeOf = (error: unknown) =>
  error instanceof Error && 'code' in error ? String(error.code) : ''
const MISSING = ['ENOENT', 'ENOTDIR']
/** What `act` gives, or undefined when its file or its folder is not there. */
function unlessMissing<Result>(act: () => Result): Result | undefined {
  try {
    return act()
  } catch (error) {
    if (!MISSING.includes(codeOf(error))) throw error
    return undefined
  }
}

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

/** The text of a revision: its head on one line, then the body as given, then a closing brace. */
function textOf(held: Held): string {
  if (!('body' in held)) return `${JSON.stringify(held)}\n`
  const { body, ...head } = held
  return `${JSON.stringify(head).slice(0, -1)},"body":\n${body}\n}\n`
}
/** Refuses what could not be read again. */
function check(dates: readonly number[], body = '0'): void {
  try {
    JSON.parse(body)
    if (dates.every(Number.isFinite)) return
  } catch {}
  throw new LugosConfigError('a record has a body in JSON, and dates that are finite numbers')
}

/**
 * Keeps records in JSON files under `folder`, for the processes of one machine. Opening creates the
 * folder, readable by its owner only, and fails where the file system has no hard links, or where
 * others can write. Each call blocks the process while the disk works. Files hold what the records
 * hold, in clear.
 */
export const jsonStorage = (folder: string): RecordStorage => jsonStorageOver(fs, folder)

export function jsonStorageOver(
  files: Files,
  folder: string,
  ids: IdGen = randomIds,
): RecordStorage {
  const root = resolve(folder)

  const opened = <Result>(path: string, flags: string, act: (file: number) => Result): Result => {
    const file = files.openSync(path, flags, 0o600)
    try {
      return act(file)
    } finally {
      files.closeSync(file)
    }
  }
  const flush = (path: string) => opened(path, 'r', (file) => files.fsyncSync(file))
  /** Flushes `path` and each folder above it, up to `top`. */
  const flushUp = (path: string, top: string) => {
    flush(path)
    if (path !== top && path !== dirname(path)) flushUp(dirname(path), top)
  }
  /** Writes a new file, flushed. */
  const write = (path: string, text: string) =>
    opened(path, 'wx', (file) => {
      const bytes = Buffer.from(text)
      for (let at = 0; at < bytes.length; ) {
        const written = files.writeSync(file, bytes, at, bytes.length - at)
        if (written === 0) throw new Error(`the disk takes no more of ${path}`)
        at += written
      }
      files.fsyncSync(file)
    })
  /** The text of a revision with `null` for its body, which is not read. */
  const headOf = (path: string) =>
    opened(path, 'r', (file) => {
      let head = Buffer.alloc(0)
      let length = -1
      for (; length !== 0 && !head.includes('\n'); ) {
        const part = Buffer.alloc(8_192)
        length = files.readSync(file, part)
        head = Buffer.concat([head, part.subarray(0, length)])
      }
      const tail = Buffer.alloc(3)
      files.readSync(file, tail, 0, 3, Math.max(0, files.fstatSync(file).size - 3))
      const line = head.toString().split('\n', 1)[0] ?? ''
      return line.endsWith('"body":') ? `${line}\nnull${tail}` : line
    })
  const makeFolder = (path: string) => {
    for (let turn = 1; ; turn++) {
      try {
        return files.mkdirSync(path, { recursive: true, mode: 0o700 })
      } catch (error) {
        // Another process removed, meanwhile, an empty folder on the way.
        if (turn === LOOKS || !['EEXIST', 'ENOENT'].includes(codeOf(error))) throw error
      }
    }
  }
  const namesIn = (place: string) => unlessMissing(() => files.readdirSync(place)) ?? []
  /** Removes a folder if nothing is in it. */
  const removeEmpty = (path: string) => {
    try {
      files.rmdirSync(path)
    } catch (error) {
      if (!['ENOTEMPTY', 'EEXIST', ...MISSING].includes(codeOf(error))) throw error
    }
  }
  const removeAll = (path: string) => {
    if (!files.lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) {
      files.rmSync(path, { force: true })
      return
    }
    for (const name of namesIn(path)) removeAll(join(path, name))
    removeEmpty(path)
  }
  const isOld = (path: string) => {
    const stat = files.statSync(path, { throwIfNoEntry: false })
    return stat !== undefined && stat.mtimeMs < systemClock.now() - HOUR
  }

  const kindFolder = (kind: string) => join(root, folderName('kind', kind))
  const partition = (kind: string, tenant: string | undefined) =>
    join(kindFolder(kind), tenant === undefined ? 'no-tenant' : folderName('tenant', tenant))
  const placeOf = ({ kind, tenant, id }: RecordKey) =>
    join(partition(kind, tenant), folderName('id', id))
  /** Where the creation and the purge of the record of `place` work. */
  const asideOf = (place: string) => join(dirname(place), `.${basename(place)}`)
  const fileOf = (generation: string, revision: number) => join(generation, `${revision}.json`)

  const generationIn = (place: string) => {
    const name = namesIn(place).find((each) => each.startsWith('gen-'))
    return name && join(place, name)
  }
  const revisionsIn = (generation: string) =>
    namesIn(generation)
      .filter((name) => /^[1-9]\d*\.json$/.test(name))
      .map((name) => Number.parseInt(name, 10))
      .sort((a, b) => a - b)
  const lastIn = (generation: string) => revisionsIn(generation).at(-1)

  /** A revision, or undefined when it is not there; its body is read when asked for. */
  const open = (generation: string, revision: number, whole = false): Held | undefined => {
    const file = fileOf(generation, revision)
    const text = unlessMissing(() => (whole ? files.readFileSync(file, 'utf8') : headOf(file)))
    if (text === undefined) return undefined
    try {
      const held: Held = JSON.parse(text)
      if (held.revision === revision && placeOf(held.key) === dirname(generation)) {
        if (!('index' in held)) {
          if ('deletedAt' in held || 'purged' in held) return held
        } else {
          // Cut short, or written again by another program: never half read.
          const start = text.indexOf('\n') + 1
          if (text.endsWith('\n}\n') && text.slice(0, start).endsWith('"body":\n')) {
            return { ...held, body: text.slice(start, -'\n}\n'.length) }
          }
        }
      }
    } catch {}
    throw new StoreDamaged({
      file: relative(root, file),
      revision,
      ...damagedKey(generation, revision),
    })
  }
  /** The error of a record without any revision: what a person, or a partial copy, left. */
  const hollow = (place: string) =>
    new StoreDamaged({ file: relative(root, place), revision: 0, ...keyOf(place) })
  /** The key of a damaged record, from an older revision, or from its folders. */
  const damagedKey = (generation: string, revision: number): { readonly key?: RecordKey } => {
    const older = revisionsIn(generation).filter((each) => each < revision)
    for (const each of older.reverse()) {
      try {
        const held = open(generation, each)
        if (held) return { key: held.key }
      } catch {}
    }
    return keyOf(dirname(generation))
  }
  /** The key that the names of the folders tell; not for an id stored under its hash. */
  const keyOf = (place: string): { readonly key?: RecordKey } => {
    const names = relative(root, place).split(sep)
    const [kind = '', tenant, id = ''] = names.map((name) => /^[a-z]+=(.*)$/.exec(name)?.[1])
    const [k, t, i] = [kind, tenant ?? '', id].map(decodeURIComponent)
    const key = { kind: k ?? '', id: i ?? '', ...(tenant !== undefined && { tenant: t ?? '' }) }
    return id !== '' && placeOf(key) === place ? { key } : {}
  }
  /** The newest revision. A damaged one is an error, never an older state in silence. */
  const newest = (place: string, whole = false) => {
    for (let turn = 0; turn < LOOKS; turn++) {
      const generation = generationIn(place)
      if (generation === undefined) return undefined
      // No revision: a listing that missed them, or a generation moved away since.
      const last = lastIn(generation)
      const held = last && open(generation, last, whole)
      if (held) return { generation, held }
    }
    throw hollow(place)
  }
  const recordsIn = (folder: string) =>
    namesIn(folder)
      .filter((name) => RECORD.test(name))
      .map((name) => join(folder, name))

  /** Empties the folder aside: what a purge moved there, and drafts, every one or the old ones. */
  const sweep = (aside: string, everything = false) => {
    const names = namesIn(aside)
    for (const name of names) {
      const path = join(aside, name)
      if (!everything && !name.endsWith('.gone') && !isOld(path)) continue
      // Moved first, because the creation that prepares it could still put it in place.
      const gone = name.endsWith('.gone') ? path : join(aside, `${ids.next()}.gone`)
      if (gone !== path) unlessMissing(() => files.renameSync(path, gone))
      removeAll(gone)
    }
    if (names.length > 0) unlessMissing(() => flush(aside))
    removeEmpty(aside)
  }
  /** Removes the drafts of processes that died more than an hour ago. */
  const oldDrafts = (generation: string) => {
    for (const name of namesIn(generation)) {
      const path = join(generation, name)
      if (name.endsWith('.draft') && isOld(path)) removeAll(path)
    }
  }
  /**
   * Removes every revision before `revision`, and every draft. Twice: a writer that looked just
   * before the first pass can take an old name during it, but has no draft left after it.
   */
  const erase = (generation: string, revision: number) => {
    for (let pass = 0; pass < 2; pass++) {
      for (const old of revisionsIn(generation)) {
        if (old < revision) removeAll(fileOf(generation, old))
      }
      for (const name of namesIn(generation)) {
        if (name.endsWith('.draft')) removeAll(join(generation, name))
      }
    }
    sweep(asideOf(dirname(generation)), true)
    unlessMissing(() => flush(generation))
  }
  /** Moves a purged generation away, then removes it: nothing is added to it since its end. */
  const clear = (generation: string) => {
    const place = dirname(generation)
    const aside = asideOf(place)
    makeFolder(aside)
    unlessMissing(() => files.renameSync(generation, join(aside, `${ids.next()}.gone`)))
    unlessMissing(() => flush(place))
    unlessMissing(() => flush(aside))
    sweep(aside)
    removeEmpty(place)
    flush(dirname(place))
  }

  /** Why a change had no end: a record without any revision, or its drafts that disappear. */
  const stuck = (place: string) => {
    const generation = generationIn(place)
    return generation !== undefined && lastIn(generation) === undefined
      ? hollow(place)
      : new Error(`the drafts of ${place} disappear`)
  }

  /** Makes the first revision of a record, in a generation of its own. */
  function create(key: RecordKey, content: Content): ChangeOutcome {
    const place = placeOf(key)
    const aside = asideOf(place)
    for (let turn = 0; turn < LOOKS; turn++) {
      const generation = generationIn(place)
      if (generation !== undefined) {
        const last = lastIn(generation)
        if (last === undefined) continue
        unlessMissing(() => flush(generation))
        const start = startOf(generation, last)
        if (start === undefined) continue
        if (start === 'damaged' || !('purged' in start)) return 'moved'
        clear(generation)
      }
      // What lugos did not write there would refuse the new generation.
      for (const name of namesIn(place)) {
        if (!name.startsWith('gen-')) removeAll(join(place, name))
      }
      const made = join(aside, `${ids.next()}.draft`)
      const first = join(made, `gen-${ids.next()}`)
      try {
        makeFolder(first)
        write(fileOf(first, 1), textOf({ key, revision: 1, change: ids.next(), ...content }))
        flush(first)
        flush(made)
        files.renameSync(made, place)
      } catch (error) {
        removeAll(made)
        // Another creation won, or its draft was removed: look again.
        if (!['ENOTEMPTY', 'EEXIST', 'ENOENT'].includes(codeOf(error))) throw error
        continue
      }
      try {
        flushUp(place, root)
        sweep(aside)
        return 'ok'
      } catch {
        return 'unknown'
      }
    }
    throw stuck(place)
  }
  /** What a change starts from; undefined when it is gone. A damaged one can be replaced. */
  const startOf = (generation: string, revision: number) => {
    try {
      return open(generation, revision)
    } catch (error) {
      if (error instanceof StoreDamaged) return 'damaged'
      throw error
    }
  }

  /** Writes the revision after `from`, if `accepts` takes the one it starts from. */
  function follow(
    key: RecordKey,
    from: number,
    content: Content,
    accepts: (start: Held | 'damaged', generation: string) => boolean,
  ): ChangeOutcome {
    const place = placeOf(key)
    const revision = from + 1
    for (let turn = 0; turn < LOOKS; turn++) {
      const generation = generationIn(place)
      if (generation === undefined) return 'moved'
      // What this change rests on must survive a power cut too.
      unlessMissing(() => flush(generation))
      const last = lastIn(generation)
      if (last === undefined) continue
      if (last !== from) return 'moved'
      const start = startOf(generation, from)
      if (start === undefined) continue
      if (start !== 'damaged' && 'purged' in start) return 'moved'
      if (!accepts(start, generation)) return 'moved'
      const change = ids.next()
      const path = join(generation, `.${change}.draft`)
      const after = start !== 'damaged' && { after: start.change }
      try {
        write(path, textOf({ key, revision, change, ...after, ...content }))
        // Again, once the draft is there: a deletion that ended since has removed it, or will.
        if (lastIn(generation) !== from) {
          removeAll(path)
          return 'moved'
        }
        files.linkSync(path, fileOf(generation, revision))
      } catch (error) {
        removeAll(path)
        if (codeOf(error) === 'EEXIST') return 'moved'
        // A deletion that ends removed the draft, or the generation was purged: look again.
        if (codeOf(error) !== 'ENOENT') throw error
        continue
      }
      try {
        removeAll(path)
        return settle(generation, revision, change, start, 'deletedAt' in content)
      } catch {
        return 'unknown'
      }
    }
    throw stuck(place)
  }
  /** What to answer once a change has its name, and what the change lets go. */
  function settle(
    generation: string,
    revision: number,
    change: string,
    start: Held | 'damaged',
    deletes: boolean,
  ): ChangeOutcome {
    flushUp(generation, root)
    const revisions = revisionsIn(generation)
    const last = revisions.at(-1) ?? 0
    // The newest name is never removed, so the last change is done, and so is one that another
    // started from. Otherwise this process may have slept, and taken a name that was used.
    if (last !== revision && open(generation, revision + 1)?.after !== change) {
      removeAll(fileOf(generation, revision))
      return 'unknown'
    }
    if (deletes) erase(generation, revision)
    // A new record over a mark: the deletion may have died before it erased the old one.
    else if (start !== 'damaged' && 'deletedAt' in start) erase(generation, revision - 1)
    for (const old of revisions) if (old <= last - KEPT) removeAll(fileOf(generation, old))
    oldDrafts(generation)
    return 'ok'
  }

  openRoot()
  /** Creates the folder, and refuses one where this storage cannot keep its promises. */
  function openRoot(): void {
    const advice = 'give another one, openStores(jsonStorage(folder))'
    try {
      const made = makeFolder(root)
      if (made !== undefined) flushUp(root, dirname(made))
      const path = join(root, `.${ids.next()}.draft`)
      try {
        write(path, '')
        files.linkSync(path, `${path}.link`)
      } finally {
        removeAll(path)
        removeAll(`${path}.link`)
      }
    } catch (error) {
      throw new LugosConfigError(
        `cannot keep records in ${root}, which must be a folder that this user can write, on a file system with hard links; ${advice}: ${error}`,
      )
    }
    const me = currentUser()
    const { uid, mode } = files.statSync(root)
    if (me !== undefined && uid !== me && uid !== 0) {
      throw new LugosConfigError(
        `${root} belongs to another user, who could forge an answer: ${advice}, or change its owner`,
      )
    }
    if (me !== undefined && (mode & 0o022) !== 0) {
      throw new LugosConfigError(
        `others can write in ${root}, and so forge an answer: run chmod go-w on it, or ${advice}, such as one inside it that does not exist yet`,
      )
    }
    for (const name of namesIn(root)) {
      // Left by a process that died while it opened the storage.
      if (/^\..*\.(?:draft|link)$/.test(name) && isOld(join(root, name)))
        removeAll(join(root, name))
      if (name.startsWith('kind') && files.lstatSync(join(root, name)).isSymbolicLink()) {
        throw new LugosConfigError(`${name} is a link in ${root}: remove it, or ${advice}`)
      }
    }
  }

  return {
    async read(key) {
      const held = newest(placeOf(key), true)?.held
      if (held === undefined || 'purged' in held) return undefined
      const { revision } = held
      return 'body' in held
        ? { revision, index: held.index, body: held.body }
        : { revision, deleted: true }
    },
    async replace(key, revision, body, index) {
      check([index.createdAt, index.updatedAt], body)
      const content = { index, body }
      return revision === 0 ? create(key, content) : follow(key, revision, content, () => true)
    },
    async delete(key, revision, at) {
      check([at])
      // What a dead creation prepared; a live one prepares it again.
      sweep(asideOf(placeOf(key)), true)
      return follow(key, revision, { deletedAt: at }, (start, generation) => {
        if (start === 'damaged' || !('deletedAt' in start)) return true
        // Over a mark: finishes what a process killed during the deletion left.
        erase(generation, revision)
        return false
      })
    },
    async find(kind, query, options) {
      const damaged: DamagedRecord[] = []
      const records = recordsIn(partition(kind, query.tenant)).flatMap((place) => {
        try {
          const held = newest(place, options.bodies)?.held
          if (held === undefined || !('body' in held)) return []
          const { key, revision, index, body } = held
          return [{ key, revision, index, body }]
        } catch (error) {
          if (!(error instanceof StoreDamaged)) throw error
          const { file, revision, key } = error
          damaged.push({ file, revision, ...(key && { key }) })
          return []
        }
      })
      const page = pageOf(records, query, JSON.stringify([kind, query]), options)
      return { ...page, damaged: options.cursor === undefined ? damaged : [] }
    },
    async purgeMarks(kind, before) {
      let count = 0
      for (const name of namesIn(kindFolder(kind))) {
        if (!/^(?:no-tenant$|tenant)/.test(name)) continue
        const folder = join(kindFolder(kind), name)
        for (const aside of namesIn(folder)) {
          if (aside.startsWith('.id')) sweep(join(folder, aside))
        }
        for (const place of recordsIn(folder)) if (purge(place, before)) count++
      }
      return count
    },
  }

  /** Purges a mark older than `before`; tells whether this call is the one that did. */
  function purge(place: string, before: number): boolean {
    const isOver = (held: Held | 'damaged') =>
      held !== 'damaged' && 'deletedAt' in held && held.deletedAt < before
    let found: ReturnType<typeof newest>
    try {
      found = newest(place)
    } catch (error) {
      if (error instanceof StoreDamaged) return false
      throw error
    }
    if (found === undefined) return false
    const { generation, held } = found
    oldDrafts(generation)
    const ended = isOver(held)
      ? follow(held.key, held.revision, { purged: true }, isOver) === 'ok'
      : false
    if (ended || 'purged' in held) clear(generation)
    return ended
  }
}

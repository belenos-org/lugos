// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The second part of the `RecordStorage` contract (ADR 0030, sections 3 and 12): several processes
// change one record at random, and their common log must have an order that explains every answer.
// A revision is written once, so that order is the revisions', and the check is exact.

import { seededRandom } from './random.ts'
import type {
  ChangeOutcomeShape,
  RecordIndexShape,
  RecordStorageShape,
  StoredRecordShape,
} from './record-storage.ts'
import { canonical } from './store-contracts.ts'

/** A race: what each process does over the storage it opened, and the check of their common log. */
export type RecordStorageRace = {
  /** How many processes run `work` at once, numbered from 0. */
  readonly workers: number
  /**
   * One process's part. `log` appends a line to one log that all processes share, and returns once
   * it is there: the order of its lines is the clock of the check. A file opened for appending does.
   */
  work(
    storage: RecordStorageShape,
    worker: number,
    log: (line: string) => void | Promise<void>,
  ): Promise<void>
  /** Rejects with the rule that the storage broke. `lines` is the common log, in its order. */
  check(storage: RecordStorageShape, lines: readonly string[]): Promise<void>
}

type Asked =
  | { readonly op: 'read' }
  | { readonly op: 'replace'; readonly revision: number; readonly change: string }
  | { readonly op: 'delete'; readonly revision: number }
type Answer = {
  readonly outcome?: ChangeOutcomeShape
  readonly revision?: number
  readonly deleted?: true
  /** The change whose body was read, and the one whose index was. */
  readonly change?: string
  readonly index?: string
}
/** One operation, between the lines of its start and its end; a process that died gives no end. */
type Operation = { readonly who: string; readonly start: number; end: number } & Asked & Answer

const WORKERS = 5
const OPERATIONS = 14
const KIND = 'race'
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const indexOf = (change: string, group: string): RecordIndexShape => ({
  status: change,
  group,
  labels: {},
  createdAt: 1,
  updatedAt: 1,
})

const answerOf = (held: StoredRecordShape | undefined): Answer => {
  if (held === undefined) return { revision: 0 }
  if ('deleted' in held) return { revision: held.revision, deleted: true }
  const body: { change: string } = JSON.parse(held.body)
  return { revision: held.revision, change: body.change, index: held.index.status }
}

/** Reads the common log. */
function operationsOf(lines: readonly string[]): Operation[] {
  const operations = new Map<string, Operation>()
  for (const [line, text] of lines.entries()) {
    const { who, ...event }: { who: string } & Asked & Answer = JSON.parse(text)
    const started = operations.get(who)
    if (started === undefined) {
      const asked = { who, start: line, end: Number.POSITIVE_INFINITY, ...event }
      operations.set(who, event.op === 'read' ? asked : { ...asked, outcome: 'unknown' })
    } else {
      // A change that nobody can vouch for may still be done after its answer.
      const end = event.outcome === 'unknown' ? Number.POSITIVE_INFINITY : line
      Object.assign(started, event, { end })
    }
  }
  return [...operations.values()]
}

const fail = (rule: string, what: string): never => {
  throw new Error(`${rule}: ${what}`)
}
const say = ({ who, op, start }: Operation) => `${op} ${who} (line ${start + 1})`

/** Checks the operations on one record; returns its last revision and the change that made it. */
function explain(operations: readonly Operation[]) {
  /** The change that made each revision. */
  const made: (Operation | undefined)[] = []
  const changes = operations.flatMap((each) => (each.op === 'read' ? [] : [each]))
  const reads = operations.filter(
    ({ op, end }) => op === 'read' && end !== Number.POSITIVE_INFINITY,
  )
  const make = (revision: number, change: Operation) => {
    const other = made[revision]
    if (other !== undefined && other !== change) {
      fail('one change per revision', `${say(other)} and ${say(change)} both made ${revision}`)
    }
    made[revision] = change
  }
  /** Changes from `revision` that may be done although nobody was told: the first one started. */
  const doubtful = (revision: number, op?: 'delete') =>
    changes.find(
      (change) =>
        change.revision === revision &&
        change.outcome === 'unknown' &&
        (op === undefined || change.op === op),
    )
  for (const change of changes) {
    if (change.outcome === 'ok') make(change.revision + 1, change)
  }
  for (const read of reads) {
    const { revision = 0, change, index, deleted } = read
    if (deleted) {
      const by = made[revision] ?? doubtful(revision - 1, 'delete')
      if (by?.op !== 'delete')
        fail('a deletion leaves a mark', `${say(read)} gives a mark nobody left`)
      else make(revision, by)
    } else if (change !== undefined) {
      const by = changes.find((each) => each.op === 'replace' && each.change === change)
      if (by?.op !== 'replace') return fail('a body is one that was written', say(read))
      if (by.outcome === 'moved')
        fail('a refused change is not done', `${say(read)} gives ${say(by)}`)
      if (index !== change)
        fail('the index changes with the body', `${say(read)} gives two changes`)
      if (by.revision + 1 !== revision) fail('a change adds 1 to the revision', say(by))
      make(revision, by)
    }
  }
  for (const change of changes) {
    if (change.outcome !== 'moved') continue
    const by = made[change.revision + 1] ?? doubtful(change.revision)
    if (by === undefined) return fail('a change is refused only if the record moved', say(change))
    make(change.revision + 1, by)
  }
  return { made, reads, changes }
}

/**
 * Checks that each revision can have been made at one moment: inside its own change, after the last
 * one, not before a read that gives an older one starts, and not after a read that gives it, or a
 * refusal that it explains, ends.
 */
function inOrder({ made, reads, changes }: ReturnType<typeof explain>): void {
  const rule = 'a read gives the last acknowledged change'
  let after: { line: number; why: Operation } | undefined
  for (const [revision, change] of made.entries()) {
    if (change === undefined) continue
    const older = reads.filter((read) => (read.revision ?? 0) < revision)
    for (const why of [change, ...older]) {
      if (after === undefined || why.start > after.line) after = { line: why.start, why }
    }
    const newer = reads.filter((read) => (read.revision ?? 0) >= revision)
    const refused = changes.filter(
      (each) => each.outcome === 'moved' && each.revision === revision - 1,
    )
    for (const why of [change, ...newer, ...refused]) {
      if (after && why.end < after.line) {
        fail(rule, `${say(after.why)} does not know revision ${revision}, which ${say(why)} knew`)
      }
    }
  }
}

/**
 * The second part of the contract, for a storage that several processes, or several connections,
 * share: one race over one record, drawn from `seed`. Give every race of a storage another seed;
 * start `workers` processes, each with its own storage, and check the common log once they end.
 */
export function recordStorageRace(seed: number): RecordStorageRace {
  const key = { kind: KIND, id: `race-${seed}` }
  const ready = (worker: number) => ({ kind: `${KIND}-ready`, id: `${seed}-${worker}` })
  return {
    workers: WORKERS,
    async work(storage, worker, log) {
      const random = seededRandom(seed * 1_000 + worker)
      // Again until it is there: a storage may answer that it does not know.
      while ((await storage.read(ready(worker))) === undefined) {
        await storage.replace(ready(worker), 0, '{}', indexOf('ready', key.id))
      }
      for (let other = 0, turn = 0; other < WORKERS; turn++) {
        if ((await storage.read(ready(other))) !== undefined) other++
        else if (turn === 30_000) throw new Error(`worker ${other} of ${WORKERS} never started`)
        else await pause(1)
      }
      let known: Answer = { revision: 0 }
      const past = [0]
      const ask = async (who: string, asked: Asked, act: () => Promise<Answer>) => {
        await log(JSON.stringify({ who, ...asked }))
        const answer = await act()
        await log(JSON.stringify({ who, ...answer }))
        return answer
      }
      for (let turn = 0; turn < OPERATIONS; turn++) {
        const who = `${worker}.${turn}`
        // Without a wait, each process would be done before the next one starts; with one before
        // every operation, nothing would move fast.
        if (random.int(0, 1) === 0) await pause(random.int(0, 3))
        const draw = random.int(1, 10)
        if (draw <= 4) {
          known = await ask(who, { op: 'read' }, async () => answerOf(await storage.read(key)))
          past.push(known.revision ?? 0)
          continue
        }
        // One change in ten is late: it starts from a revision this process saw before.
        const revision = draw === 5 ? random.pick(past) : (known.revision ?? 0)
        const deletes = draw === 10 && revision > 0 && known.deleted !== true
        const { outcome } = deletes
          ? await ask(who, { op: 'delete', revision }, async () => ({
              outcome: await storage.delete(key, revision, 1),
            }))
          : await ask(who, { op: 'replace', revision, change: who }, async () => {
              const body = JSON.stringify({ change: who })
              return { outcome: await storage.replace(key, revision, body, indexOf(who, key.id)) }
            })
        if (outcome === 'ok') known = { revision: revision + 1, ...(deletes && { deleted: true }) }
      }
    },
    async check(storage, lines) {
      const operations = operationsOf(lines)
      if (operations.length === 0) fail('the log', 'it is empty')
      // One last read, after every process: it must give the last change, and `find` its index.
      const line = lines.length
      const last = answerOf(await storage.read(key))
      const read: Operation = { who: 'check', op: 'read', start: line, end: line + 1, ...last }
      inOrder(explain([...operations, read]))
      const { found } = await storage.find(KIND, { group: key.id }, { limit: 10 })
      const live = last.change === undefined ? [] : [[key.id, last.revision, last.change]]
      const listed = found.map((each) => [each.key.id, each.revision, each.index.status])
      if (canonical(listed) !== canonical(live)) {
        fail(
          'the index changes with the body',
          `find gives ${canonical(listed)}, not ${canonical(live)}`,
        )
      }
    },
  }
}

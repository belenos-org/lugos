// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Two processes over one JSON record, each paused before any of its calls to the file system while
// others work, and a small model of the port that must explain every answer and every read.
//
// A storage works in one go, so a pause is played: the actor stops at call n by an error, and
// later runs again with the results of its first n calls, then goes on for real.
import * as fs from 'node:fs'
import { join } from 'node:path'
import { seededRandom } from '@lugos/testing'
import type { ChangeOutcome } from '../../src/index.ts'
import { type Files, jsonStorageOver } from '../../src/runtime/json-storage.ts'

/** What a process asks: a change from a revision, a purge of every mark, or a read. */
export type Asked =
  | { readonly op: 'replace' | 'delete'; readonly revision: number }
  | { readonly op: 'purge' | 'read' }
/** The record of the model: `change` says who wrote it, '' over a mark. */
type Held = { readonly revision: number; readonly change: string }
type Answer =
  | { readonly outcome: ChangeOutcome }
  | { readonly held: Held }
  | { readonly purged: number }
type Operation = { who: string; asked: Asked; start: number; end: number; answer?: Answer }

const KEY = { kind: 'k', id: 'r' }
const NEVER = Number.POSITIVE_INFINITY
/** The text of a change: what must not stay on the disk after a deletion. */
export const textOf = (who: string) => `text of ${who}`
const paused = new Error('paused')
/** Flushing has no effect that another process sees, and makes a test wait for a busy disk. */
export const quick: Files = { ...fs, fsyncSync: () => {} }

type Call = { readonly value?: unknown; readonly error?: unknown; readonly bytes?: Uint8Array }

/** One process, which can stop before its n-th call and go on later. */
export class Actor {
  readonly #calls: Call[] = []
  #at = 0
  #limit: number | string = NEVER
  #stopped = false
  #named = 0
  readonly #storage
  readonly #run: () => Promise<Answer>
  constructor(folder: string, who: string, asked: Asked, files: Files = quick) {
    const through = new Proxy(files, {
      get: (target, name) => {
        const call: unknown = Reflect.get(target, name)
        if (typeof call !== 'function') return call
        return (...args: unknown[]) =>
          this.#call(args, String(name), () => Reflect.apply(call, fs, args))
      },
    })
    const ids = { next: () => `${who}-${this.#named++}` }
    this.#storage = jsonStorageOver(through, folder, ids)
    this.#run = () => this.#ask(who, asked)
    this.#calls.length = 0
  }

  #call(args: readonly unknown[], name: string, act: () => unknown): unknown {
    const n = this.#at++
    const buffer = name === 'readSync' && args[1] instanceof Uint8Array ? args[1] : undefined
    const before = this.#calls[n]
    if (before !== undefined) {
      if (before.bytes) buffer?.set(before.bytes)
      if ('error' in before) throw before.error
      return before.value
    }
    // Once stopped, what the storage still tries has no effect either.
    if (name === this.#limit || (typeof this.#limit === 'number' && n >= this.#limit)) {
      this.#stopped = true
    }
    if (this.#stopped) throw paused
    try {
      const value = act()
      this.#calls.push({ value, ...(buffer && { bytes: buffer.slice() }) })
      return value
    } catch (error) {
      this.#calls.push({ error })
      throw error
    }
  }

  async #ask(who: string, asked: Asked): Promise<Answer> {
    const storage = this.#storage
    if (asked.op === 'purge') return { purged: await storage.purgeMarks(KEY.kind, NEVER) }
    if (asked.op === 'delete') return { outcome: await storage.delete(KEY, asked.revision, 1) }
    if (asked.op === 'replace') {
      const index = { status: who, labels: {}, createdAt: 1, updatedAt: 1 }
      const body = JSON.stringify({ who, text: textOf(who) })
      return { outcome: await storage.replace(KEY, asked.revision, body, index) }
    }
    const held = await storage.read(KEY)
    if (held === undefined) return { held: { revision: 0, change: '' } }
    if ('deleted' in held) return { held: { revision: held.revision, change: '' } }
    const { who: change }: { who: string } = JSON.parse(held.body)
    return { held: { revision: held.revision, change } }
  }

  /** Goes on, and stops before call `limit`, or before the first one named so; undefined when it is paused there. */
  async run(
    limit: number | 'linkSync' | 'renameSync' | 'rmSync' = NEVER,
  ): Promise<Answer | undefined> {
    this.#at = 0
    this.#named = 1_000
    this.#limit = limit
    this.#stopped = false
    const answer = await this.#run().catch((error: unknown) => {
      if (error !== paused) throw error
      return undefined
    })
    return this.#stopped ? undefined : answer
  }
}

/** The records that `asked` can leave over `held`, given its answer; none when it is wrong. */
function leaves({ who, asked, answer }: Operation, held: Held): readonly Held[] {
  const mark = held.revision > 0 && held.change === ''
  const none = { revision: 0, change: '' }
  if (asked.op === 'read') {
    const seen = answer && 'held' in answer ? answer.held : undefined
    const same = seen?.revision === held.revision && seen.change === held.change
    return seen === undefined || same ? [held] : []
  }
  if (asked.op === 'purge') {
    if (answer && 'purged' in answer && answer.purged > 0) return mark ? [none] : []
    // It died, or another sweep finished its work: its count can be short, never too high.
    return mark ? [held, none] : [held]
  }
  if (asked.op !== 'replace' && asked.op !== 'delete') return []
  const refused = held.revision !== asked.revision || (asked.op === 'delete' && held.change === '')
  const next = { revision: asked.revision + 1, change: asked.op === 'delete' ? '' : who }
  const outcome = answer && 'outcome' in answer ? answer.outcome : 'unknown'
  if (outcome === 'ok') return refused ? [] : [next]
  if (outcome === 'moved') return refused ? [held] : []
  return refused ? [held] : [held, next]
}

/** Whether one order of the operations, each inside its start and its end, explains them all. */
function explained(operations: readonly Operation[], held: Held): boolean {
  const asked = operations.filter(({ answer }) => answer !== undefined)
  if (asked.every(({ end }) => end === NEVER)) return true
  const first = Math.min(...operations.map(({ end }) => end))
  return operations.some(
    (operation) =>
      operation.start <= first &&
      leaves(operation, held).some((next) =>
        explained(
          operations.filter((other) => other !== operation),
          next,
        ),
      ),
  )
}

type Act = 'save' | 'delete' | 'purge'
const NINE: readonly Act[] = Array.from({ length: 9 }, () => 'save')
/** The records a run starts from: what was done, one complete change after the other. */
export const STARTS = {
  nothing: [],
  'a record': ['save'],
  'nine changes': NINE,
  'a mark': ['save', 'delete'],
  'a record over a mark': ['save', 'delete', 'save'],
  'purged once': ['save', 'delete', 'purge', 'save'],
} as const
/** What others do, whole, while the two actors are paused. */
export const MEANWHILE = {
  nothing: [],
  save: ['save'],
  'nine saves': NINE,
  delete: ['delete'],
  purge: ['purge'],
  'purge, create': ['purge', 'save'],
  'delete, purge': ['delete', 'purge'],
  'delete, purge, create': ['delete', 'purge', 'save'],
  'delete, create': ['delete', 'save'],
  // The numbers start again: a late process meets its own in a newer record.
  'purge, create, save': ['purge', 'save', 'save'],
  'purge, create, delete': ['purge', 'save', 'delete'],
} as const
/** The two actors' choices, given the last revision: from it, from the one before, or from 0. */
const CHOICES = ['create', 'save', 'late save', 'delete', 'purge'] as const
type Choice = (typeof CHOICES)[number]
function askedBy(choice: Choice, last: number): Asked {
  if (choice === 'purge') return { op: 'purge' }
  if (choice === 'delete') return { op: 'delete', revision: last }
  const revision = choice === 'create' ? 0 : choice === 'save' ? last : Math.max(0, last - 1)
  return { op: 'replace', revision }
}

export type Scenario = {
  readonly start: keyof typeof STARTS
  readonly a: Choice
  readonly b: Choice
  /** The call before which each one stops. */
  readonly stopA: number
  readonly stopB: number
  readonly meanwhile: keyof typeof MEANWHILE
  /** Whether the others work before `b` starts, or once both are paused. */
  readonly early: boolean
  /** Who goes on first; with 'nobody', both die there. */
  readonly first: 'a' | 'b' | 'nobody'
}

/**
 * Plays one scenario in a new folder. `wrong` says what no order explains, or which text is left
 * on the disk after a deletion; `ends` says which actors had ended before their stop.
 */
export async function play(root: string, scenario: Scenario) {
  const { start, a, b, stopA, stopB, meanwhile, early, first } = scenario
  const folder = fs.mkdtempSync(join(root, 'p-'))
  let now = 0
  let others = 0
  const operations: Operation[] = []
  const whole = async (who: string, asked: Asked) => {
    const operation: Operation = { who, asked, start: ++now, end: NEVER }
    operations.push(operation)
    const answer = await new Actor(folder, who, asked).run()
    Object.assign(operation, { answer, end: ++now })
    return answer && 'held' in answer ? answer.held : { revision: 0, change: '' }
  }
  const look = () => whole(`look-${others++}`, { op: 'read' })
  const all = async (acts: readonly Act[]) => {
    for (const act of acts) {
      const { revision } = await look()
      const asked = act === 'purge' ? ({ op: act } as const) : undefined
      const op = act === 'save' ? 'replace' : 'delete'
      await whole(`other-${others++}`, asked ?? { op, revision })
    }
  }
  try {
    await all(STARTS[start])
    const { revision } = await look()
    const part = (who: string, choice: Choice) => {
      const asked = askedBy(choice, revision)
      const operation: Operation = { who, asked, start: 0, end: NEVER }
      const actor = new Actor(folder, who, asked)
      return async (limit?: number) => {
        if (operation.start === 0) {
          operation.start = ++now
          operations.push(operation)
        }
        if (operation.end !== NEVER) return true
        const answer = await actor.run(limit)
        if (answer === undefined) return false
        Object.assign(operation, { answer, end: ++now })
        return true
      }
    }
    const [goA, goB] = [part('a', a), part('b', b)]
    const endedA = await goA(stopA)
    await look()
    if (early) await all(MEANWHILE[meanwhile])
    const endedB = await goB(stopB)
    await look()
    if (!early) await all(MEANWHILE[meanwhile])
    await look()
    if (first !== 'nobody') {
      for (const go of first === 'a' ? [goA, goB] : [goB, goA]) {
        await go()
        await look()
      }
    }
    const last = await look()
    const wrong = explained(operations, { revision: 0, change: '' })
      ? []
      : [
          operations
            .map(({ who, asked, answer }) => JSON.stringify([who, asked, answer]))
            .join('\n'),
        ]
    if (first !== 'nobody' && last.change === '') {
      for (const name of fs.readdirSync(folder, { recursive: true, encoding: 'utf8' })) {
        const path = join(folder, name)
        if (fs.statSync(path).isFile() && fs.readFileSync(path, 'utf8').includes('text of')) {
          wrong.push(`text left in ${name}`)
        }
      }
    }
    return { wrong, ends: { a: endedA, b: endedB } }
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
}

const keysOf = <Name extends string>(of: Readonly<Record<Name, unknown>>) =>
  Object.keys(of).filter((name): name is Name => name in of)
/** Every choice of a scenario but the two stops; a seed shuffles them. */
export function* scenes() {
  for (const start of keysOf(STARTS))
    for (const a of CHOICES)
      for (const b of CHOICES)
        for (const meanwhile of keysOf(MEANWHILE))
          for (const early of meanwhile === 'nothing' ? [false] : [false, true])
            for (const first of ['a', 'b', 'nobody'] as const)
              yield { start, a, b, meanwhile, early, first }
}

const say = (scenario: Scenario, wrong: readonly string[]) =>
  wrong.length === 0 ? [] : [`${JSON.stringify(scenario)}\n${wrong.join('\n')}`]

/** Plays `count` scenarios drawn from `seed`. */
export async function sample(root: string, seed: number, count: number) {
  const random = seededRandom(seed)
  const all = [...scenes()]
  const problems: string[] = []
  for (let n = 0; n < count; n++) {
    // A change makes 10 to 70 calls: a stop after the last one is a process that does not sleep.
    const scenario = { ...random.pick(all), stopA: random.int(0, 70), stopB: random.int(0, 70) }
    problems.push(...say(scenario, (await play(root, scenario)).wrong))
  }
  return problems
}

/** Plays every pause of both actors in each scene of one part out of `parts`. */
export async function every(root: string, part: number, parts: number) {
  const problems: string[] = []
  let count = 0
  for (const [n, scene] of [...scenes()].entries()) {
    if (n % parts !== part) continue
    for (let stopA = 0, endedA = false; !endedA; stopA++) {
      for (let stopB = 0, endedB = false; !endedB; stopB++) {
        const scenario = { ...scene, stopA, stopB }
        const { wrong, ends } = await play(root, scenario)
        endedA = ends.a
        endedB = ends.b
        count++
        problems.push(...say(scenario, wrong))
      }
    }
  }
  return { count, problems }
}

// As a program, `<runtime> pauses.ts <folder> <part> <parts>`, it plays one part of them all.
if (process.argv[1] === import.meta.filename) {
  const [root = '', part, parts] = process.argv.slice(2)
  console.log(JSON.stringify(await every(root, Number(part), Number(parts))))
}

// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The campaign of FR-STO3 to FR-STO5 and FR-STO10 over one storage: kills, races, histories and
// sweeps, each with processes of app.ts, and every pause of two processes, played by pauses.ts. The normal gate runs a short version; scripts/stores-campaign/run.sh runs
// the full counts. Every verdict comes from the log of the outside service, the raw files or the
// order of a common log, never from the store under test.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { seededRandom } from '@lugos/testing'
import { openStores } from '../../src/index.ts'
import type { Kill, Options } from './app.ts'
import { unexplained } from './linearizable.ts'
import { type Raw, rawRecords, storageOf } from './storages.ts'

const APP = join(import.meta.dirname, 'app.ts')
const PAUSES = join(import.meta.dirname, 'pauses.ts')
/** How many scenarios run at once. */
const AT_ONCE = 6

const linesOf = (folder: string, file: string) =>
  existsSync(join(folder, file))
    ? readFileSync(join(folder, file), 'utf8').split('\n').filter(Boolean)
    : []
const fresh = (root: string, name: string) => {
  const folder = join(root, name)
  mkdirSync(folder, { recursive: true })
  return folder
}

/** Runs one process of app.ts; resolves with what it wrote as an error, and whether it was killed. */
function start(
  mode: string,
  storage: string,
  folder: string,
  options: Options = {},
  killAfterMs?: number,
): Promise<{ readonly killed: boolean; readonly error: string }> {
  return new Promise((resolve, reject) => {
    const args = [APP, mode, storage, folder, JSON.stringify(options)]
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let said = ''
    child.stderr.on('data', (chunk) => {
      said += String(chunk)
    })
    const kill = () => child.kill('SIGKILL')
    const timer = killAfterMs === undefined ? undefined : setTimeout(kill, killAfterMs)
    const limit = setTimeout(() => child.kill('SIGTERM'), 60_000)
    child.on('error', reject)
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      clearTimeout(limit)
      const error =
        code === 0 || signal === 'SIGKILL' ? '' : `ended with ${code ?? signal}: ${said}`
      resolve({ killed: signal === 'SIGKILL', error })
    })
  })
}

async function pooled(tasks: readonly (() => Promise<void>)[]): Promise<void> {
  const left = [...tasks]
  const worker = async () => {
    for (let task = left.shift(); task; task = left.shift()) await task()
  }
  await Promise.all(Array.from({ length: AT_ONCE }, worker))
}

const statusOf = (raw: Raw | undefined): string => {
  const held: { status?: string } = Object(raw?.record)
  return held.status ?? 'absent'
}

/** What went wrong in a scenario that ended: nothing, or one line for each broken promise. */
function broken(folder: string): string[] {
  let records: Raw[]
  try {
    records = rawRecords(join(folder, 'store'))
  } catch (error) {
    return [`unreadable record: ${error}`]
  }
  const problems: string[] = []
  const effects = linesOf(folder, 'service.log').length
  if (effects > 1) problems.push(`doubled effect: ${effects}`)
  if (effects === 0) problems.push('effect never done')
  for (const line of linesOf(folder, 'answers.log')) {
    const [id, status]: string[] = JSON.parse(line)
    const held = statusOf(records.find((raw) => raw.kind === 'approval' && raw.id === id))
    if (held !== status) problems.push(`lost approval: ${id} was ${status}, the disk says ${held}`)
  }
  const run = statusOf(records.find(({ kind }) => kind === 'run'))
  if (run !== 'ended') problems.push(`unfinished run: ${run}`)
  return problems
}

/** The outcome of one part of the campaign. */
export type Result = { readonly count: number; readonly problems: readonly string[] }

/**
 * FR-STO3: `count` processes killed, each in a run of its own that another process then finishes.
 * Half die at a chosen moment (before or after each change of the stores, and around the outside
 * effect), the others at a random one. A write in place lasts 3 ms, which a random moment can miss
 * on a busy machine: that storage also dies in the middle of one.
 */
export async function kills(storage: string, root: string, count: number): Promise<Result> {
  const random = seededRandom(7)
  const whole = fresh(root, 'whole')
  const began = performance.now()
  const { error } = await start('drive', storage, whole)
  const lifeMs = performance.now() - began
  if (error !== '') return { count: 0, problems: [`without a kill: ${error}`] }
  const changes = Number(linesOf(whole, 'changes')[0])

  const points: Kill[] = Array.from({ length: changes }, (_, n) => n + 1).flatMap((at) => [
    { when: 'before', at },
    { when: 'after', at },
    ...(storage === 'json written in place' ? [{ when: 'during', at } as const] : []),
  ])
  points.push({ when: 'before effect', at: 0 }, { when: 'after effect', at: 0 })
  const problems: string[] = []
  let killed = 0
  await pooled(
    Array.from({ length: count }, (_, n) => {
      const keys = random.int(0, 1) === 0
      const kill = n % 2 === 0 ? points[Math.floor(random.next() * points.length)] : undefined
      const planned = Math.round(lifeMs * (0.3 + 0.7 * random.next()))
      return async () => {
        let folder = fresh(root, `kill-${n}`)
        let afterMs = kill === undefined ? planned : undefined
        // A timer can fire before the first change, or after the end: again on a new folder.
        for (let turn = 0; ; turn++) {
          const first = await start(
            'drive',
            storage,
            folder,
            { keys, ...(kill && { kill }) },
            afterMs,
          )
          if (first.error !== '') return void problems.push(`kill-${n}: ${first.error}`)
          if (first.killed && existsSync(join(folder, 'began'))) break
          if (turn === 40) return void problems.push(`kill-${n}: the process never died in time`)
          if (afterMs !== undefined) afterMs = Math.round(afterMs * (first.killed ? 1.15 : 0.9))
          folder = fresh(root, `kill-${n}-${turn}`)
        }
        killed++
        const { error } = await start('drive', storage, folder, { keys })
        const found =
          error === '' ? broken(folder) : [`failed recovery: ${error}`, ...broken(folder)]
        const what = kill ? `${kill.when} ${kill.at}` : `after ${afterMs} ms`
        problems.push(...found.map((problem) => `kill-${n} (${what}): ${problem}`))
      }
    }),
  )
  return { count: killed, problems }
}

/** FR-STO4: eight processes resume one answered run, `count` times: one wins. */
export async function resumes(storage: string, root: string, count: number): Promise<Result> {
  const problems: string[] = []
  for (let n = 0; n < count; n++) {
    const folder = fresh(root, `resume-${n}`)
    const said = [await start('drive', storage, folder, { untilAnswered: true })]
    const options = { workers: 8, leaseMs: 60_000 }
    said.push(
      ...(await Promise.all(
        Array.from({ length: options.workers }, () => start('resume', storage, folder, options)),
      )),
    )
    for (const { error } of said) if (error !== '') problems.push(`resume-${n}: ${error}`)
    const winners = linesOf(folder, 'winners.log').filter((line) => line === 'won').length
    if (winners !== 1) problems.push(`resume-${n}: ${winners} winners`)
    const effects = linesOf(folder, 'service.log').length
    if (effects !== 1) problems.push(`resume-${n}: ${effects} effects`)
  }
  return { count, problems }
}

/** FR-STO4: six processes answer the same `count` requests: one answer each is kept. */
export async function answers(storage: string, root: string, count: number): Promise<Result> {
  const folder = fresh(root, 'answers')
  const { approvals } = openStores(storageOf(storage, join(folder, 'store')))
  const requests = Array.from({ length: count }, (_, n) => `request-${n}`)
  for (const requestId of requests) {
    const dates = { createdAt: 1, expiresAt: 2 }
    const record = { requestId, runId: 'run-1', assignees: ['ana'], ...dates } as const
    await approvals.put({ ...record, status: 'pending', version: 0 })
  }
  writeFileSync(join(folder, 'requests'), requests.join('\n'))
  const said = await Promise.all(
    Array.from({ length: 6 }, (_, worker) =>
      start('answer', storage, folder, { worker, workers: 6 }),
    ),
  )
  const problems = said.flatMap(({ error }) => (error === '' ? [] : [`answers: ${error}`]))
  const accepted: string[][] = linesOf(folder, 'winners.log').map((line) => JSON.parse(line))
  const records = new Map(rawRecords(join(folder, 'store')).map((raw) => [raw.id, raw.record]))
  for (const requestId of requests) {
    const winners = accepted.flatMap(([id, who]) => (id === requestId ? [who] : []))
    const held: { answeredBy?: string } = Object(records.get(requestId))
    if (winners.length !== 1 || winners[0] !== held.answeredBy) {
      problems.push(`${requestId}: accepted from ${winners}, the disk says ${held.answeredBy}`)
    }
  }
  return { count, problems }
}

/**
 * FR-STO5: `count` random histories of five processes over a run, an approval and the state of an
 * approval's run. Their logs stay in `<root>/<seed>.log`, for Porcupine.
 */
export async function histories(storage: string, root: string, count: number): Promise<Result> {
  mkdirSync(root, { recursive: true })
  const seeds = Array.from({ length: count }, (_, seed) => seed)
  const workers = 5
  const said = await Promise.all(
    Array.from({ length: workers }, (_, worker) =>
      start('history', storage, root, { worker, workers, seeds }),
    ),
  )
  const problems = said.flatMap(({ error }) => (error === '' ? [] : [`histories: ${error}`]))
  for (const seed of seeds) {
    const wrong = unexplained(linesOf(root, `${seed}.log`))
    if (wrong.length > 0)
      problems.push(`history ${seed}: no order explains the ${wrong.join(', ')}`)
  }
  return { count, problems }
}

/**
 * FR-STO10: two processes create and delete their records `rounds` times under the same ids, while
 * two others purge every mark. No record said to be created is lost, no mark is counted twice, and
 * none stays. A count can be short: a creation finishes a purge before its sweep sees it done.
 */
export async function sweeps(storage: string, root: string, rounds: number): Promise<Result> {
  const modes = ['churn', 'churn', 'sweep', 'sweep']
  const said = await Promise.all(
    modes.map((mode, worker) => start(mode, storage, root, { worker, workers: 4, rounds })),
  )
  const problems = said.flatMap(({ error }) => (error === '' ? [] : [`sweeps: ${error}`]))
  problems.push(...linesOf(root, 'wrong.log'))
  const done = linesOf(root, 'done.log').map((line): string[] => JSON.parse(line))
  const raw = new Map(rawRecords(join(root, 'store')).map((each) => [each.id, each]))
  for (const [id, text] of new Map(done.map(([id = '', , text]) => [id, text]))) {
    const held = statusOf(raw.get(id))
    if (held !== text) problems.push(`${id}: last ${text}, the disk says ${held}`)
  }
  const times = (what: string) => done.filter(([, each]) => each === what).length
  const last = await storageOf(storage, join(root, 'store')).purgeMarks('note', 2)
  const purged = linesOf(root, 'purged').reduce((sum, count) => sum + Number(count), last)
  if (purged + times('over a mark') > times('deleted')) {
    problems.push(
      `${times('deleted')} marks: ${times('over a mark')} replaced, ${purged} said to be purged`,
    )
  }
  const left = rawRecords(join(root, 'store')).filter(({ record }) => record === undefined)
  if (left.length > 0) problems.push(`${left.length} marks stay after the last purge`)
  return { count: done.length, problems }
}

/** FR-STO10: every pause of two processes over one JSON record, shared between the processors. */
export async function pauses(root: string): Promise<Result> {
  const parts = availableParallelism()
  const results = await Promise.all(
    Array.from({ length: parts }, (_, part) => {
      const args = [PAUSES, fresh(root, `${part}`), `${part}`, `${parts}`]
      return new Promise<Result>((resolve, reject) => {
        const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'] })
        let said = ''
        child.stdout.on('data', (chunk) => {
          said += String(chunk)
        })
        child.on('error', reject)
        child.on('close', (code) =>
          resolve(
            code === 0 ? JSON.parse(said) : { count: 0, problems: [`part ${part} ended: ${code}`] },
          ),
        )
      })
    }),
  )
  return {
    count: results.reduce((sum, { count }) => sum + count, 0),
    problems: results.flatMap(({ problems }) => problems),
  }
}

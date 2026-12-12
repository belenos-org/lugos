// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The full campaign of FR-STO3 to FR-STO5 and FR-STO10 on one shipped storage, then on storages broken on
// purpose, which it must catch. `campaign.ts run <folder> <storage>` runs it and prints one line
// per part; `campaign.ts compare <folder>` reads the histories again beside Porcupine's verdicts,
// `porcupine.jsonl`, and prints both. See scripts/stores-campaign/run.sh.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  answers,
  histories,
  kills,
  pauses,
  type Result,
  resumes,
  sweeps,
} from '../../typescript/packages/stores/test/support/campaign.ts'
import { unexplained } from '../../typescript/packages/stores/test/support/linearizable.ts'
import { SHIPPED } from '../../typescript/packages/stores/test/support/storages.ts'

/** The counts of the criteria. */
const KILLS = 220
const RESUMES = 100
const REQUESTS = 40
const HISTORIES = 120
/** Each makes ten changes. */
const ROUNDS = 1_000

/** Right, though it sometimes cannot tell: no history of it may be refused. */
const DOUBTFUL = 'doubtful'
/** What each part must catch, and how many times it tries. */
const BROKEN = {
  kills: ['json that answers before it writes', 'json written in place'],
  races: ['look-then-write', 'revision ignored'],
  histories: [
    'json that answers before it writes',
    'json written in place',
    'look-then-write',
    'revision ignored',
    'stale read',
    'accepted change reported as refused',
  ],
} as const

const linesOf = (path: string) => readFileSync(path, 'utf8').split('\n').filter(Boolean)

async function run(root: string, storage: string): Promise<string[]> {
  if (!SHIPPED.some((name) => name === storage)) return [`no shipped storage named ${storage}`]
  const wrong: string[] = []
  const part = async (
    name: string,
    on: string,
    broken: boolean,
    act: (storage: string, folder: string) => Promise<Result>,
  ) => {
    const folder = name === 'histories' ? join(root, 'histories', on) : join(root, name, on)
    mkdirSync(folder, { recursive: true })
    const began = performance.now()
    const { count, problems } = await act(on, folder)
    const seconds = ((performance.now() - began) / 1_000).toFixed(1)
    console.log(`${name} | ${on} | ${count} | ${problems.length} problems | ${seconds} s`)
    for (const problem of problems.slice(0, broken ? 2 : 20)) console.log(`    ${problem}`)
    if (broken ? problems.length === 0 : problems.length > 0) {
      wrong.push(`${name} on ${on}: ${broken ? 'its fault was not caught' : 'must pass'}`)
    }
  }
  await part('kills', storage, false, (on, folder) => kills(on, folder, KILLS))
  await part('resumes', storage, false, (on, folder) => resumes(on, folder, RESUMES))
  await part('answers', storage, false, (on, folder) => answers(on, folder, REQUESTS))
  await part('histories', storage, false, (on, folder) => histories(on, folder, HISTORIES))
  await part('sweeps', storage, false, (on, folder) => sweeps(on, folder, ROUNDS))
  // What matters is the order of the calls: on a memory file system, for millions of cases.
  if (storage === 'json') await part('pauses', storage, false, () => pauses('/pauses'))
  await part('histories', DOUBTFUL, false, (on, folder) => histories(on, folder, HISTORIES))
  for (const name of BROKEN.kills) await part('kills', name, true, (on, at) => kills(on, at, 40))
  for (const name of BROKEN.races) {
    await part('resumes', name, true, (on, folder) => resumes(on, folder, 10))
    await part('answers', name, true, (on, folder) => answers(on, folder, REQUESTS))
  }
  for (const name of BROKEN.histories) {
    await part('histories', name, true, (on, folder) => histories(on, folder, 40))
  }
  writeFileSync(join(root, 'right.json'), JSON.stringify([storage, DOUBTFUL]))
  return wrong
}

/** Prints one line per storage; returns the problems. */
function compare(root: string): string[] {
  const right: readonly string[] = JSON.parse(readFileSync(join(root, 'right.json'), 'utf8'))
  const judged = new Map(
    linesOf(join(root, 'porcupine.jsonl')).map((line): [string, boolean] => {
      const each: { storage: string; seed: string; linearizable: boolean } = JSON.parse(line)
      return [`${each.storage}/${each.seed}`, each.linearizable]
    }),
  )
  const problems: string[] = []
  for (const storage of readdirSync(join(root, 'histories')).sort()) {
    const folder = join(root, 'histories', storage)
    const logs = readdirSync(folder).filter((name) => name.endsWith('.log'))
    let ours = 0
    let theirs = 0
    for (const name of logs) {
      const history = `${storage}/${name.slice(0, -'.log'.length)}`
      const refused = unexplained(linesOf(join(folder, name))).length > 0
      const linearizable = judged.get(history)
      if (refused) ours++
      if (linearizable === false) theirs++
      if (linearizable !== !refused) {
        problems.push(`${history}: ours ${refused ? 'refuses' : 'accepts'}, the other does not`)
      }
    }
    console.log(
      `${storage}: ${logs.length} histories, refused by our check ${ours}, by Porcupine ${theirs}`,
    )
    if (right.includes(storage) === theirs > 0) problems.push(`${storage}: the wrong verdict`)
  }
  return problems
}

const [command, root = '', storage = 'json'] = process.argv.slice(2)
if (!existsSync(root)) throw new Error('use: campaign.ts run <folder> <storage> | compare <folder>')
const problems = command === 'compare' ? compare(root) : await run(root, storage)
for (const problem of problems) console.error(`campaign: ${problem}`)
process.exitCode = problems.length > 0 ? 1 : 0

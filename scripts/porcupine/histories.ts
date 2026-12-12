// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Compares the check of `recordStorageRace` with Porcupine's, race by race (FR-STO1).
// `histories.ts record <folder> <races>` races each storage, shipped or for the tests, and writes what our check says;
// `histories.ts compare <folder>` reads it beside the checker's `porcupine.jsonl`. Both judge the
// same logs. Our check knows two things more, which a linearizability model does not see: the
// index, and one read after the race. See scripts/porcupine/run.sh.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FAULTS } from '../../typescript/packages/stores/test/support/file-storage.ts'
import { race, verdict } from '../../typescript/packages/stores/test/support/races.ts'
import { SHIPPED } from '../../typescript/packages/stores/test/support/storages.ts'

type Said = { readonly storage: string; readonly seed: string; readonly refused?: string }
type Judged = { readonly storage: string; readonly seed: string; readonly linearizable: boolean }

const RIGHT: readonly string[] = [...SHIPPED, 'none', 'doubtful']
/** The faults that no race over one record can show to the model. */
const UNSEEN: readonly string[] = ['index not updated', 'order lost']
const BATCH = 20

async function record(root: string, races: number): Promise<void> {
  const said: Said[] = []
  for (const storage of [...RIGHT, ...FAULTS]) {
    const folder = join(root, storage)
    mkdirSync(folder)
    const seeds = Array.from({ length: races }, (_, seed) => seed)
    for (let at = 0; at < races; at += BATCH) {
      await race(folder, storage, seeds.slice(at, at + BATCH))
    }
    for (const seed of seeds) {
      const refused = await verdict(folder, storage, seed)
      said.push({ storage, seed: String(seed), ...(refused !== undefined && { refused }) })
    }
  }
  writeFileSync(join(root, 'ours.json'), JSON.stringify(said))
}

/** Prints one line per storage; returns the problems. */
function compare(root: string): string[] {
  const ours: readonly Said[] = JSON.parse(readFileSync(join(root, 'ours.json'), 'utf8'))
  const judged = new Map(
    readFileSync(join(root, 'porcupine.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line): [string, Judged] => {
        const each: Judged = JSON.parse(line)
        return [`${each.storage}/${each.seed}`, each]
      }),
  )
  const problems: string[] = []
  for (const storage of new Set(ours.map((each) => each.storage))) {
    const races = ours.filter((each) => each.storage === storage)
    let refusedByOurs = 0
    let refusedByModel = 0
    for (const { seed, refused } of races) {
      const linearizable = judged.get(`${storage}/${seed}`)?.linearizable
      if (linearizable === undefined) problems.push(`${storage}/${seed}: not judged`)
      if (refused !== undefined) refusedByOurs++
      if (linearizable === false) refusedByModel++
      const beyondTheModel = /^the index changes with the body: |\bread check\b/.test(refused ?? '')
      if (linearizable === false && refused === undefined) {
        problems.push(`${storage}/${seed}: Porcupine refuses it, our check does not`)
      }
      if (linearizable === true && refused !== undefined && !beyondTheModel) {
        problems.push(`${storage}/${seed}: our check alone refuses it: ${refused}`)
      }
    }
    console.log(
      `${storage}: ${races.length} races, refused by our check ${refusedByOurs}, by Porcupine ${refusedByModel}`,
    )
    const right = RIGHT.includes(storage)
    if (right && refusedByOurs + refusedByModel > 0) problems.push(`${storage}: a right storage`)
    if (!right && !UNSEEN.includes(storage) && refusedByModel === 0) {
      problems.push(`${storage}: no race shows its fault to Porcupine`)
    }
  }
  return problems
}

const [command, root = '', races = '120'] = process.argv.slice(2)
if (command === 'record') await record(root, Number(races))
else if (command === 'compare') {
  const problems = compare(root)
  for (const problem of problems) console.error(`porcupine: ${problem}`)
  process.exitCode = problems.length > 0 ? 1 : 0
} else throw new Error('use: histories.ts record <folder> <races> | compare <folder>')

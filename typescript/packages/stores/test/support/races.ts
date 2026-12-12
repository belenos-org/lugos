// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Runs the part of the contract for several processes over the test storages in files. Run as a
// program, `<runtime> races.ts <folder> <variant> <worker> <seed>...`, it is one of the processes.
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { recordStorageRace } from '@lugos/testing/contracts'
import { FAULTS, type Fault, fileStorage, type Variant } from './file-storage.ts'

const isFault = (name: string): name is Fault => FAULTS.some((fault) => fault === name)
const variantOf = (name: string): Variant => {
  if (name === 'none' || name === 'doubtful' || isFault(name)) return name
  throw new Error(`no storage named ${name}`)
}
const logOf = (folder: string, seed: number) => join(folder, `${seed}.log`)

/** The log of the race of `seed` in `folder`, one line of JSON per event. */
export const linesOf = (folder: string, seed: number): string[] =>
  existsSync(logOf(folder, seed))
    ? readFileSync(logOf(folder, seed), 'utf8').split('\n').filter(Boolean)
    : []

/** Runs the race of every seed over the storage `variant` in `folder`, its processes at once. */
export async function race(folder: string, variant: Variant, seeds: readonly number[]) {
  const { workers } = recordStorageRace(0)
  await Promise.all(
    Array.from(
      { length: workers },
      (_, worker) =>
        new Promise<void>((resolve, reject) => {
          const args = [import.meta.filename, folder, variant, worker, ...seeds].map(String)
          const child = spawn(process.execPath, args, { stdio: ['ignore', 'ignore', 'pipe'] })
          let said = ''
          child.stderr.on('data', (chunk) => {
            said += String(chunk)
          })
          child.on('error', reject)
          child.on('close', (code) =>
            code === 0
              ? resolve()
              : reject(new Error(`worker ${worker} ended with ${code}: ${said}`)),
          )
        }),
    ),
  )
}

/** What the contract says of the race of `seed`: the message of its refusal, or undefined. */
export const verdict = (folder: string, variant: Variant, seed: number) =>
  recordStorageRace(seed)
    .check(fileStorage(join(folder, 'records'), variant), linesOf(folder, seed))
    .then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    )

if (process.argv[1] === import.meta.filename) {
  const [folder = '', variant = '', worker = '', ...seeds] = process.argv.slice(2)
  const storage = fileStorage(join(folder, 'records'), variantOf(variant))
  for (const seed of seeds.map(Number)) {
    await recordStorageRace(seed).work(storage, Number(worker), (line) =>
      appendFileSync(logOf(folder, seed), `${line}\n`),
    )
  }
}

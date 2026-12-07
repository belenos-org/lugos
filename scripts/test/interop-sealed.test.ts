// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The sealed-store interop (ADR 0021, section 3; FR-PRT15): the reference, Python and Rust each
// seal the approval store of `conformance/interop/sealed-store.json` with `encrypted`, then each
// opens the other two's stores. The trees here are planted: the reference seals every party's
// store and writes every opened file, as faithful writers would; the language writers run in
// their images in `scripts/ci-local.sh interop`.
import { spawnSync } from 'node:child_process'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  INPUT,
  openedText,
  PARTIES,
  type Party,
  SUCCESS,
  sealedOf,
  sealedWritersOf,
  sealReference,
} from '../interop-sealed.ts'
import { LANGUAGES } from '../lib/interop.ts'

const root = join(import.meta.dirname, '../..')

const trees: string[] = []
afterEach(() => {
  for (const tree of trees.splice(0)) rmSync(tree, { recursive: true, force: true })
})

const WRITERS = [
  'python/governance/tests/conformance/test_sealed_interop.py',
  'rust/governance/tests/conformance_sealed_interop.rs',
]

/**
 * A tree holding a copy of the script and what it reads, both language writers, and every
 * party's store and opened files as faithful writers leave them: each sealed by the reference
 * (with its own random IVs), each other party's store opened by the reference.
 */
async function plantedTree(): Promise<string> {
  const path = mkdtempSync(join(tmpdir(), 'lugos-interop-sealed-'))
  trees.push(path)
  for (const folder of ['scripts/conformance', 'scripts/lib']) {
    cpSync(join(root, folder), join(path, folder), { recursive: true })
  }
  cpSync(join(root, 'scripts/interop-sealed.ts'), join(path, 'scripts/interop-sealed.ts'))
  symlinkSync(join(root, 'node_modules'), join(path, 'node_modules'))
  mkdirSync(join(path, INPUT, '..'), { recursive: true })
  cpSync(join(root, INPUT), join(path, INPUT))
  for (const writer of WRITERS) {
    mkdirSync(join(path, writer, '..'), { recursive: true })
    writeFileSync(join(path, writer), '')
  }
  for (const party of PARTIES) await sealReference(path, party)
  for (const language of LANGUAGES) {
    for (const from of PARTIES.filter((party) => party !== language)) {
      writeFileSync(
        join(path, sealedOf(language), `opened-${from}.json`),
        await openedText(path, from),
      )
    }
  }
  return path
}

/** Rewrites the JSON file `file` of the tree with `change`. */
function rewrite(path: string, file: string, change: (value: Record<string, unknown>) => void) {
  const value = JSON.parse(readFileSync(join(path, file), 'utf8'))
  change(value)
  writeFileSync(join(path, file), `${JSON.stringify(value)}\n`)
}

type Entry = { record: Record<string, unknown> }

/** The approval entry of `requestId` in a store or opened file. */
const approval = (value: Record<string, unknown>, requestId: string): Entry => {
  const entries = value.approvals as Entry[]
  const found = entries.find((entry) => entry.record.requestId === requestId)
  if (found === undefined) throw new Error(`no approval ${requestId}`)
  return found
}

/** Runs the check half of the script in the tree, as `scripts/ci-local.sh interop` does. */
function check(path: string) {
  const run = spawnSync(process.execPath, ['scripts/interop-sealed.ts', 'check'], {
    cwd: path,
    encoding: 'utf8',
  })
  return { status: run.status, stdout: run.stdout, stderr: run.stderr }
}

describe('the sealed-store interop', () => {
  it('FR-PRT15: given an approval store sealed by each language and one sealed by the reference, when scripts/interop-sealed.ts runs, then the reference opens each language’s store and each language’s opened files equal the input; a tampered Python store and a Rust opened file that differs fail, naming the language’s file and the record', async () => {
    const path = await plantedTree()
    const faithful = check(path)
    expect([faithful.status, faithful.stdout.trim(), faithful.stderr]).toEqual([0, SUCCESS, ''])

    const store = `${sealedOf('python')}/store.json`
    rewrite(path, store, (value) => {
      const { record } = approval(value, 'q1')
      const envelope = JSON.parse(record.reason as string)
      envelope.ct = `${envelope.ct.startsWith('A') ? 'B' : 'A'}${envelope.ct.slice(1)}`
      record.reason = JSON.stringify(envelope)
    })
    const opened = `${sealedOf('rust')}/opened-python.json`
    rewrite(path, opened, (value) => {
      approval(value, 'q3').record.content = { slot: '10:00' }
    })
    const failed = check(path)
    expect(failed.status).toBe(1)
    expect(failed.stdout).toBe('')
    expect(failed.stderr.trim().split('\n')).toEqual([
      `interop-sealed: ${store}: approval q1 (tenant acme): the reference cannot open it (store_decrypt_failed)`,
      `interop-sealed: ${opened}: approval q3: differs from ${INPUT}`,
    ])
  }, 60_000)

  it('FR-PRT15: given a Rust writer that left no file opening the reference’s store, and a Python store with a record missing, when the check runs, then it fails naming each file', async () => {
    const path = await plantedTree()
    rmSync(join(path, sealedOf('rust'), 'opened-reference.json'))
    const store = `${sealedOf('python')}/store.json`
    rewrite(path, store, (value) => {
      value.runs = (value.runs as { runId: string }[]).filter((run) => run.runId !== 'run-2')
    })
    const failed = check(path)
    expect(failed.status).toBe(1)
    expect(failed.stderr.trim().split('\n')).toEqual([
      `interop-sealed: ${store}: run run-2: missing`,
      `interop-sealed: ${sealedOf('rust')}/opened-reference.json: missing; the rust writer did not open the reference's store`,
    ])
  }, 60_000)

  it('FR-PRT15: given the interop stage of scripts/ci-local.sh, when the sealed case is added, then the run writers’ lines and their output line are unchanged and the sealed case runs in commands of its own, sealing in every party before any party opens', () => {
    const script = readFileSync(join(root, 'scripts/ci-local.sh'), 'utf8')
    const stage = /^interop\(\) \{\n([\s\S]*?)\n\}$/m.exec(script)?.[1] ?? ''
    const lines = stage.split('\n')
    expect(lines.slice(0, 6)).toEqual([
      '  stage interop',
      '  run --network=none "$UV311_IMAGE" .cache/bin/bun scripts/interop-write.ts python',
      '  run "$RUST_OPTIONS --network=none" "$RUST_MSRV" .cache/bin/bun scripts/interop-write.ts rust',
      `  run --network=none "$BUN_IMAGE" sh -c 'bun scripts/build.ts &&`,
      '    LUGOS_CONFORMANCE_FROM=python bun scripts/conformance/interop.ts &&',
      `    LUGOS_CONFORMANCE_FROM=rust bun scripts/conformance/interop.ts'`,
    ])
    const sealed = lines
      .slice(6)
      .filter((line) => line.includes('interop-sealed.ts'))
      .map((line) => /interop-sealed\.ts (.*)$/.exec(line)?.[1])
    expect(sealed).toEqual([
      'seal reference',
      'seal python',
      'seal rust',
      'open python',
      'open rust',
      'check',
    ])
    expect(SUCCESS.startsWith('interop-sealed: ')).toBe(true)
  })

  it('FR-PRT15: given the two language writers, when they are listed for each step, then the Python writer runs one test method of test_sealed_interop.py and the Rust writer one test of conformance_sealed_interop.rs', () => {
    const python = sealedWritersOf(root, 'python', 'seal')
    expect(python).toEqual([
      {
        file: WRITERS[0],
        cwd: 'python/governance',
        command: [
          join(root, 'python/.venv/bin/python'),
          ...['-m', 'unittest', 'discover', '-s', 'tests', '-t', '.'],
          ...['-p', 'test_sealed_interop.py', '-k', 'test_seals_the_store'],
        ],
      },
    ])
    expect(sealedWritersOf(root, 'rust', 'open')).toEqual([
      {
        file: WRITERS[1],
        cwd: '.',
        command: [
          ...['cargo', 'test', '--offline', '--locked', '--manifest-path', 'rust/Cargo.toml'],
          ...['-p', 'lugos-governance', '--test', 'conformance_sealed_interop'],
          ...['opens_the_other_stores', '--', '--exact'],
        ],
      },
    ])
    const parties: readonly Party[] = PARTIES
    expect(parties).toEqual(['reference', 'python', 'rust'])
  })
})

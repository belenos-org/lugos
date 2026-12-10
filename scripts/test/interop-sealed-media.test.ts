// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The sealed media store across languages (FR-PMD12's interop half, ADR 0026 §5 and A5): each
// language's writer of the sealed-store interop also seals the clear records of
// `conformance/fixtures/media/sealed.json` with its own `encrypted` into
// `conformance/out/<language>/sealed/media.json`, and `scripts/interop-sealed.ts check` has the
// reference open each to the fixture's clear records. The media check runs only when the fixture
// is in the tree, with an output line of its own, so that the pinned `interop-sealed.test.ts`,
// whose tree holds no media fixture, keeps its exact output. The trees here are planted: the
// reference seals every party's stores, as faithful writers would.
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
  MEDIA_INPUT,
  MEDIA_SUCCESS,
  openedText,
  PARTIES,
  SUCCESS,
  sealedOf,
  sealMediaReference,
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
 * A tree holding a copy of the script and what it reads, both language writers, every party's
 * approval store and opened files as faithful writers leave them, and, with `media`, the media
 * fixture and each language's media store, each sealed by the reference.
 */
async function plantedTree(media: boolean): Promise<string> {
  const path = mkdtempSync(join(tmpdir(), 'lugos-interop-sealed-media-'))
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
  if (media) {
    mkdirSync(join(path, MEDIA_INPUT, '..'), { recursive: true })
    cpSync(join(root, MEDIA_INPUT), join(path, MEDIA_INPUT))
    for (const language of LANGUAGES) await sealMediaReference(path, language)
  }
  return path
}

/** Rewrites the JSON file `file` of the tree with `change`. */
function rewrite(path: string, file: string, change: (value: Record<string, unknown>) => void) {
  const value = JSON.parse(readFileSync(join(path, file), 'utf8'))
  change(value)
  writeFileSync(join(path, file), `${JSON.stringify(value)}\n`)
}

/** Runs the check half of the script in the tree, as `scripts/ci-local.sh interop` does. */
function check(path: string) {
  const run = spawnSync(process.execPath, ['scripts/interop-sealed.ts', 'check'], {
    cwd: path,
    encoding: 'utf8',
  })
  return { status: run.status, stdout: run.stdout, stderr: run.stderr }
}

type Run = { runId: string; state: Record<string, unknown>; journal: { outcome: unknown }[] }
type Talk = { exchanges: { input: string; output: unknown }[] }

describe('the sealed media store across languages', () => {
  it('FR-PMD12: given a media store sealed by each language, when scripts/interop-sealed.ts checks the tree, then the reference opens each to the clear records of media/sealed.json and prints a line of its own after the approval stores’ line', async () => {
    const path = await plantedTree(true)
    const faithful = check(path)
    expect([faithful.status, faithful.stdout.trim().split('\n'), faithful.stderr]).toEqual([
      0,
      [SUCCESS, MEDIA_SUCCESS],
      '',
    ])
  }, 60_000)

  it('FR-PMD12: given a Python media store whose run state was tampered with, a Rust one whose conversation input is the clear parts and no Python conversation, when the check runs, then it fails naming each file and record', async () => {
    const path = await plantedTree(true)
    const python = `${sealedOf('python')}/media.json`
    rewrite(path, python, (value) => {
      const [run] = value.runs as Run[]
      if (run === undefined) throw new Error('no sealed run')
      const ct = run.state.ct as string
      run.state.ct = `${ct.startsWith('A') ? 'B' : 'A'}${ct.slice(1)}`
      value.conversations = []
    })
    const rust = `${sealedOf('rust')}/media.json`
    const clear = JSON.parse(readFileSync(join(root, MEDIA_INPUT), 'utf8')).clear
    rewrite(path, rust, (value) => {
      const [talk] = value.conversations as Talk[]
      const [exchange] = talk?.exchanges ?? []
      if (exchange === undefined) throw new Error('no sealed exchange')
      exchange.input = clear.conversations[0].exchanges[0].input
    })
    const failed = check(path)
    expect(failed.status).toBe(1)
    expect(failed.stdout.trim()).toBe(SUCCESS)
    expect(failed.stderr.trim().split('\n')).toEqual([
      `interop-sealed: ${python}: run run-1: the reference cannot open it (store_decrypt_failed)`,
      `interop-sealed: ${python}: conversation conv-1: missing`,
      `interop-sealed: ${rust}: holds forbidden text 2 of ${MEDIA_INPUT} in clear`,
      `interop-sealed: ${rust}: holds forbidden text 3 of ${MEDIA_INPUT} in clear`,
      `interop-sealed: ${rust}: holds forbidden text 4 of ${MEDIA_INPUT} in clear`,
      `interop-sealed: ${rust}: conversation conv-1: the reference cannot open it (store_decrypt_failed)`,
    ])
  }, 60_000)

  it('FR-PMD12: given a Rust writer that sealed no media store, when the check runs, then it fails naming the file; given a tree without the media fixture, the check prints the approval stores’ line alone, as before', async () => {
    const path = await plantedTree(true)
    rmSync(join(path, sealedOf('rust'), 'media.json'))
    const failed = check(path)
    expect([failed.status, failed.stderr.trim()]).toEqual([
      1,
      `interop-sealed: ${sealedOf('rust')}/media.json: missing; the rust writer sealed no media store`,
    ])

    const before = await plantedTree(false)
    const passed = check(before)
    expect([passed.status, passed.stdout.trim(), passed.stderr]).toEqual([0, SUCCESS, ''])
  }, 60_000)
})

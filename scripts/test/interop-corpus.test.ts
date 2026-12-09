// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The data corpus (ADR 0023, Q5): the run records and sealed stores each published release wrote,
// under `conformance/corpus/<release>/`, read by the current reference. The planted trees hold a
// copy of the corpus with one file made incompatible; the Python and Rust readers run in their
// images in `scripts/ci-local.sh interop` (`scripts/interop-corpus.ts`).
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkCorpus } from '../conformance/corpus.ts'
import { CORPUS, corpusEntries, RELEASES } from '../lib/corpus.ts'

const root = join(import.meta.dirname, '../..')

const trees: string[] = []
afterEach(() => {
  for (const tree of trees.splice(0)) rmSync(tree, { recursive: true, force: true })
})

/** A tree holding a copy of the reader, the run fixtures and the corpus. */
function plantedTree(): string {
  const path = mkdtempSync(join(tmpdir(), 'lugos-interop-corpus-'))
  trees.push(path)
  for (const folder of [
    'scripts/conformance',
    'scripts/lib',
    'conformance/fixtures/runs',
    CORPUS,
  ]) {
    cpSync(join(root, folder), join(path, folder), { recursive: true })
  }
  cpSync(join(root, 'scripts/interop-corpus.ts'), join(path, 'scripts/interop-corpus.ts'))
  symlinkSync(join(root, 'node_modules'), join(path, 'node_modules'))
  return path
}

/** Rewrites a JSON file of the tree with `change`. */
function rewrite(tree: string, file: string, change: (value: Record<string, unknown>) => void) {
  const value = JSON.parse(readFileSync(join(tree, file), 'utf8'))
  change(value)
  writeFileSync(join(tree, file), `${JSON.stringify(value)}\n`)
}

/** Runs the reference's reader as the interop stage does. */
function stage(tree: string) {
  const run = spawnSync(process.execPath, ['scripts/interop-corpus.ts', 'reference'], {
    cwd: tree,
    encoding: 'utf8',
  })
  return { status: run.status, stdout: run.stdout, stderr: run.stderr }
}

describe('the data corpus', () => {
  it('holds the run records of every published release, and a sealed store where the release has governance', () => {
    const entries = corpusEntries(root)
    expect(entries.map((entry) => entry.id)).toEqual(RELEASES.map((release) => release.id).sort())
    const cases = corpusEntries(root).flatMap((entry) => entry.cases)
    expect(cases.length).toBeGreaterThan(0)
    for (const release of RELEASES) {
      const entry = entries.find((each) => each.id === release.id)
      expect(entry?.cases.length, release.id).toBeGreaterThan(0)
      expect(entry?.sealed, release.id).toBe(release.sealed)
    }
  })

  it('reads with the current reference: every record resumes to its case and every store opens to its input', async () => {
    const { problems, read } = await checkCorpus(root)
    expect(problems).toEqual([])
    expect(read).toContain(`${CORPUS}/typescript-0.9.0/runs/approval-approved/record.json`)
    expect(read).toContain(`${CORPUS}/python-0.1.0/sealed/store.json`)
    expect(read).toContain(`${CORPUS}/rust-0.1.1/sealed/store.json`)
  })

  it('fails naming a planted record whose state version the current code does not read, where the faithful corpus passes', () => {
    const tree = plantedTree()
    const faithful = stage(tree)
    expect([faithful.status, faithful.stderr]).toEqual([0, ''])
    expect(faithful.stdout).toContain('interop-corpus: the reference reads')

    const file = `${CORPUS}/python-0.1.0/runs/approval-approved/record.json`
    rewrite(tree, file, (record) => {
      ;(record.state as { version: number }).version = 2
    })
    const planted = stage(tree)
    expect(planted.status).toBe(1)
    expect(planted.stderr).toContain(`interop-corpus: ${file}: `)
  }, 60_000)

  it('fails naming a planted sealed store whose envelope no longer opens', async () => {
    const tree = plantedTree()
    const file = `${CORPUS}/rust-0.1.1/sealed/store.json`
    rewrite(tree, file, (store) => {
      const [first] = store.runs as { state: { ct: string } }[]
      if (first !== undefined) first.state.ct = `A${first.state.ct.slice(1)}`
    })
    const { problems } = await checkCorpus(tree)
    expect(problems.some((problem) => problem.startsWith(`${file}: `))).toBe(true)
  })

  it('fails naming a corpus folder of a release it does not know, a release with no folder and a case with no fixture', async () => {
    const tree = plantedTree()
    cpSync(join(tree, CORPUS, 'rust-0.1.1'), join(tree, CORPUS, 'rust-9.9.9'), { recursive: true })
    rmSync(join(tree, CORPUS, 'typescript-0.9.0'), { recursive: true })
    cpSync(
      join(tree, CORPUS, 'python-0.1.0/runs/approval-denied'),
      join(tree, CORPUS, 'python-0.1.0/runs/no-such-case'),
      { recursive: true },
    )
    const { problems } = await checkCorpus(tree)
    expect(problems).toContain(`${CORPUS}/rust-9.9.9: no such release in scripts/lib/corpus.ts`)
    expect(problems).toContain(
      `${CORPUS}/typescript-0.9.0: missing; the corpus keeps the data of every published release`,
    )
    expect(problems).toContain(
      `${CORPUS}/python-0.1.0/runs/no-such-case: no such case in conformance/fixtures/runs`,
    )
  })
})

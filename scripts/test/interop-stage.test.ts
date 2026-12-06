// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The reading half of the `interop` stage run as the stage runs it (FR-LANG12, FR-LANG24): the
// command `LUGOS_CONFORMANCE_FROM=<language> bun scripts/conformance/interop.ts`, from a copy of
// the stage's scripts in a planted tree, since the script reads the tree it sits in. A faithful
// record passes; a record that a Python or Rust writer corrupted fails the stage, naming the file.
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
import { type Language, outOf } from '../lib/interop.ts'

const root = join(import.meta.dirname, '../..')
const RUNS = 'conformance/fixtures/runs'

const trees: string[] = []
afterEach(() => {
  for (const tree of trees.splice(0)) rmSync(tree, { recursive: true, force: true })
})

/**
 * A tree holding a copy of the stage's scripts, the built packages and the run fixtures, a run
 * writer in `language`, and the reference's own records written as that language's output, as a
 * faithful writer would.
 */
function stageTree(language: Language): string {
  const path = mkdtempSync(join(tmpdir(), 'lugos-interop-stage-'))
  trees.push(path)
  for (const folder of ['scripts/conformance', 'scripts/lib']) {
    cpSync(join(root, folder), join(path, folder), { recursive: true })
  }
  for (const link of ['node_modules', 'packages']) symlinkSync(join(root, link), join(path, link))
  cpSync(join(root, RUNS), join(path, RUNS), { recursive: true })
  const writer =
    language === 'python'
      ? 'python/testing/tests/conformance/test_write_runs.py'
      : 'rust/testing/tests/conformance_write_runs.rs'
  mkdirSync(join(path, writer, '..'), { recursive: true })
  writeFileSync(join(path, writer), '')
  cpSync(join(root, RUNS), join(path, outOf(language)), { recursive: true })
  return path
}

/** Rewrites one record of the tree's `language` output with `change`. */
function corrupt(
  path: string,
  language: Language,
  name: string,
  change: (record: Record<string, unknown>) => void,
): string {
  const file = join(path, outOf(language), name, 'record.json')
  const record = JSON.parse(readFileSync(file, 'utf8'))
  change(record)
  writeFileSync(file, `${JSON.stringify(record)}\n`)
  return `${outOf(language)}/${name}/record.json`
}

/** Runs the stage's reading half in the tree, as `scripts/ci-local.sh interop` does. */
function stage(path: string, language: Language) {
  const run = spawnSync(process.execPath, ['scripts/conformance/interop.ts'], {
    cwd: path,
    encoding: 'utf8',
    env: { ...process.env, LUGOS_CONFORMANCE_FROM: language },
  })
  return { status: run.status, stdout: run.stdout, stderr: run.stderr }
}

describe('the interop stage on a corrupted record', () => {
  it('FR-LANG12: given the Python output of the run cases where the approval-approved record holds its pending request with the effect read instead of write, when the interop stage reads it, then the stage exits 1 naming that record, where the faithful records pass', () => {
    const path = stageTree('python')
    const faithful = stage(path, 'python')
    expect([faithful.status, faithful.stdout.trim()]).toEqual([
      0,
      "interop: every python record equals the reference's and resumes in it",
    ])

    const name = corrupt(path, 'python', 'approval-approved', (record) => {
      const state = record.state as { approvals: { effect: string }[] }
      state.approvals[0] = { ...state.approvals[0], effect: 'read' }
    })
    const corrupted = stage(path, 'python')
    expect(corrupted.status).toBe(1)
    expect(corrupted.stderr).toContain(
      `interop: ${name}: differs from ${RUNS}/approval-approved/record.json`,
    )
  }, 60_000)

  it('FR-LANG24: given the Rust output of the run cases where the approval-denied record reads running instead of interrupted, when the interop stage reads it, then the stage exits 1 naming that record, where the faithful records pass', () => {
    const path = stageTree('rust')
    const faithful = stage(path, 'rust')
    expect([faithful.status, faithful.stdout.trim()]).toEqual([
      0,
      "interop: every rust record equals the reference's and resumes in it",
    ])

    const name = corrupt(path, 'rust', 'approval-denied', (record) => {
      record.status = 'running'
    })
    const corrupted = stage(path, 'rust')
    expect(corrupted.status).toBe(1)
    expect(corrupted.stderr).toContain(
      `interop: ${name}: differs from ${RUNS}/approval-denied/record.json`,
    )
  }, 60_000)
})

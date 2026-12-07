// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The sealed-store interop once M18 is in exit (ADR 0021, section 3; FR-PRT15): a language whose
// writer is gone is no longer skipped, since both writers exist from M18 T9 on. A new file, so
// that the pinned `interop-sealed.test.ts` stays byte-identical (FR-LANG0).
import { spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { INPUT, sealedWritersOf } from '../interop-sealed.ts'
import { LANGUAGES } from '../lib/interop.ts'

const root = join(import.meta.dirname, '../..')

const trees: string[] = []
afterEach(() => {
  for (const tree of trees.splice(0)) rmSync(tree, { recursive: true, force: true })
})

/** A tree holding the script and what it reads, no language writer, and a plan with M18 at `status`. */
function plantedTree(status: string): string {
  const path = mkdtempSync(join(tmpdir(), 'lugos-interop-sealed-exit-'))
  trees.push(path)
  for (const folder of ['scripts/conformance', 'scripts/lib']) {
    cpSync(join(root, folder), join(path, folder), { recursive: true })
  }
  cpSync(join(root, 'scripts/interop-sealed.ts'), join(path, 'scripts/interop-sealed.ts'))
  symlinkSync(join(root, 'node_modules'), join(path, 'node_modules'))
  mkdirSync(join(path, INPUT, '..'), { recursive: true })
  cpSync(join(root, INPUT), join(path, INPUT))
  mkdirSync(join(path, 'docs/context'), { recursive: true })
  writeFileSync(
    join(path, 'docs/context/plan.md'),
    `# Plan\n\n## M18 — specification\n\n**Status:** ${status}\n`,
  )
  return path
}

/** Runs the check half of the script in the tree, as `scripts/ci-local.sh interop` does. */
function check(path: string) {
  const run = spawnSync(process.execPath, ['scripts/interop-sealed.ts', 'check'], {
    cwd: path,
    encoding: 'utf8',
  })
  return { status: run.status, stdout: run.stdout, stderr: run.stderr }
}

describe('the sealed-store interop once M18 is in exit', () => {
  it('FR-PRT15: given a tree with no Python and no Rust writer, when the check runs with M18 in exit or done, then it fails naming each missing writer; with M18 proposed it skips both as before', () => {
    for (const status of ['in exit (2026-12-07)', 'done (2026-12-08)']) {
      const failed = check(plantedTree(status))
      expect([failed.status, failed.stdout]).toEqual([1, ''])
      expect(failed.stderr.trim().split('\n')).toEqual([
        'interop-sealed: python/governance/tests/conformance/test_sealed_interop.py: missing; M18 is in exit or done, so the python writer must seal and open',
        'interop-sealed: rust/governance/tests/conformance_sealed_interop.rs: missing; M18 is in exit or done, so the rust writer must seal and open',
      ])
    }
    const proposed = check(plantedTree('proposed'))
    expect([proposed.status, proposed.stderr]).toEqual([0, ''])
    expect(proposed.stdout.trim().split('\n')).toEqual(
      LANGUAGES.map(
        (language) => `interop-sealed: no ${language} writer in the tree yet; nothing to open`,
      ),
    )
  }, 60_000)

  it('FR-PRT15: given the repository, when the writers are listed for each step, then both language writers exist', () => {
    for (const step of ['seal', 'open'] as const) {
      for (const language of LANGUAGES) {
        const writers = sealedWritersOf(root, language, step)
        expect(writers.map(({ file }) => existsSync(join(root, file)))).toEqual([true])
      }
    }
  })
})

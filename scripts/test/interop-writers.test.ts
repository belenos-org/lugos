// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The writing half of the `interop` stage (ADR 0018, section 8): it reruns only the run writers of
// each language, the tests that write `conformance/out/<language>/runs/`, found by name. The
// trees here are planted; the commands run in the uv and Rust images, not here.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { writersOf } from '../lib/interop.ts'

const trees: string[] = []
afterEach(() => {
  for (const tree of trees.splice(0)) rmSync(tree, { recursive: true, force: true })
})

function plant(files: readonly string[]): string {
  const path = mkdtempSync(join(tmpdir(), 'lugos-writers-'))
  trees.push(path)
  for (const file of files) {
    mkdirSync(join(path, file, '..'), { recursive: true })
    writeFileSync(join(path, file), '')
  }
  return path
}

describe('the run writers', () => {
  it('given Python test modules and Rust test files, when the writers are listed, then only test_write_runs.py under a package tests/conformance/ and conformance_write_runs.rs under a crate tests/ are run, each with its own command', () => {
    const path = plant([
      'python/core/tests/conformance/test_events.py',
      'python/testing/tests/conformance/test_write_runs.py',
      'python/tools/tests/test_write_runs.py',
      'rust/core/tests/conformance_events.rs',
      'rust/provider-http/tests/conformance_write_runs.rs',
      'rust/tools/src/conformance_write_runs.rs',
    ])
    expect(writersOf(path, 'python')).toEqual([
      {
        file: 'python/testing/tests/conformance/test_write_runs.py',
        cwd: 'python/testing',
        command: [
          join(path, 'python/.venv/bin/python'),
          '-m',
          'unittest',
          'discover',
          '-s',
          'tests',
          '-t',
          '.',
          '-p',
          'test_write_runs.py',
        ],
      },
    ])
    expect(writersOf(path, 'rust')).toEqual([
      {
        file: 'rust/provider-http/tests/conformance_write_runs.rs',
        cwd: '.',
        command: [
          'cargo',
          'test',
          '--offline',
          '--locked',
          '--manifest-path',
          'rust/Cargo.toml',
          '-p',
          'lugos-provider-http',
          '--test',
          'conformance_write_runs',
        ],
      },
    ])
  })

  it('given a tree with no python/ and no rust/, when the writers are listed, then there are none', () => {
    const path = plant([])
    expect(writersOf(path, 'python')).toEqual([])
    expect(writersOf(path, 'rust')).toEqual([])
  })
})

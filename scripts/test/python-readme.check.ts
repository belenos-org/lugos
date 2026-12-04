// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The planted tests of the Python README blocks (FR-LANG41, Python part), which need an
// interpreter: `scripts/ci-local.sh py-check` runs this file in the uv image, and `bun test` does
// not collect it in the Bun image, which has no Python.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { pythonBlocks, runPythonBlocks } from '../lib/readme-python.ts'

let root = ''
afterEach(() => rmSync(root, { recursive: true, force: true }))

const put = (path: string, content: string) => {
  mkdirSync(join(root, path, '..'), { recursive: true })
  writeFileSync(join(root, path), content)
}

const fence = '```'

function plant(block: string): void {
  root = mkdtempSync(join(tmpdir(), 'lugos-py-readme-'))
  put(
    'python/README.md',
    ['# lugos in Python', '', `${fence}python runnable`, 'print("root")', fence, ''].join('\n'),
  )
  put(
    'python/tools/README.md',
    [
      '# lugos-tools',
      '',
      `${fence}python`,
      'raise SystemExit(3)  # not runnable: never run',
      fence,
      '',
      `${fence}python runnable`,
      block,
      fence,
      '',
    ].join('\n'),
  )
}

describe('the Python README blocks', () => {
  it('FR-LANG41: given Python blocks tagged python runnable in the Python READMEs, when py-test runs them, then every runnable block passes, and a failing block fails naming its README and line', () => {
    plant('assert sum([1, 2]) == 3')
    expect(pythonBlocks(root)).toEqual([
      { readme: 'python/README.md', line: 3, code: 'print("root")\n' },
      { readme: 'python/tools/README.md', line: 7, code: 'assert sum([1, 2]) == 3\n' },
    ])
    expect(runPythonBlocks(root, 'python3')).toEqual([])
    plant('assert sum([1, 2]) == 4')
    expect(runPythonBlocks(root, 'python3')).toEqual([
      'python/tools/README.md:7: the python runnable block failed (exit 1)',
    ])
  })
})

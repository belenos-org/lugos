// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The planted tests of the Python API snapshots (FR-LANG16), which need pyright and an interpreter:
// like python-tools.check.ts, `scripts/ci-local.sh py-check` runs this file in the uv image, and
// `bun test` does not collect it in the Bun image, which has no Python.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkPythonApi, pythonApi } from '../lib/api-python.ts'

const TIMEOUT = 60_000

let root = ''
afterEach(() => rmSync(root, { recursive: true, force: true }))

const put = (path: string, content: string) => {
  mkdirSync(join(root, path, '..'), { recursive: true })
  writeFileSync(join(root, path), content)
}

const VALUES = [
  '"""Values."""',
  '',
  'from dataclasses import dataclass',
  '',
  '',
  'def double(value: int) -> int:',
  '    """Return twice the value."""',
  '    return value * 2',
  '',
  '',
  '@dataclass(frozen=True)',
  'class Pair:',
  '    """Two values."""',
  '',
  '    left: int',
  '    right: int',
  '',
  '',
  'def _halve(value: int) -> int:',
  '    return value // 2',
  '',
].join('\n')

/** A package `lugos.core` with a public function, a public class and a private helper. */
function plantPackage(): void {
  root = mkdtempSync(join(tmpdir(), 'lugos-py-api-'))
  put('python/core/pyproject.toml', '[project]\nname = "lugos-core"\nversion = "0.1.0"\n')
  put(
    'python/core/src/lugos/core/__init__.py',
    '"""The planted core."""\n\nfrom lugos.core._values import Pair, double\n\n__all__ = ["Pair", "double"]\n',
  )
  put('python/core/src/lugos/core/_values.py', VALUES)
  put('python/core/src/lugos/core/py.typed', '')
  const venv = spawnSync('python3', ['-m', 'venv', '--without-pip', join(root, 'python/.venv')])
  expect(venv.status, String(venv.stderr)).toBe(0)
  const sitePackages = join(root, 'python/.venv/lib/python3.11/site-packages')
  writeFileSync(join(sitePackages, '_lugos_core.pth'), `${join(root, 'python/core/src')}\n`)
}

describe('the Python API snapshots', () => {
  it(
    "FR-LANG16: given api/python/<name>.pyi built from pyright --createstub and filtered to each package's __all__, when check-api runs, then the snapshots equal the generated ones",
    async () => {
      plantPackage()
      const api = pythonApi(root, 'core')
      expect(api).toContain('def double(value: int) -> int:')
      expect(api).toContain('class Pair:')
      expect(api).toContain('    left: int')
      expect(api).not.toContain('_halve')
      expect(await checkPythonApi(root, { update: false })).toEqual([
        {
          package: 'python/core',
          reason: 'python/api/core.pyi is missing: run with --update',
        },
      ])
      expect(await checkPythonApi(root, { update: true })).toEqual([])
      expect(readFileSync(join(root, 'python/api/core.pyi'), 'utf8')).toBe(api)
      expect(await checkPythonApi(root, { update: false })).toEqual([])
    },
    TIMEOUT,
  )

  it(
    "FR-LANG16: given the committed snapshots, when a public function's signature is changed, then check-api fails naming the package and the snapshot",
    async () => {
      plantPackage()
      await checkPythonApi(root, { update: true })
      put(
        'python/core/src/lugos/core/_values.py',
        VALUES.replace(
          'def double(value: int) -> int:',
          'def double(value: int, times: int = 2) -> int:',
        ),
      )
      expect(await checkPythonApi(root, { update: false })).toEqual([
        {
          package: 'python/core',
          reason: 'public API differs from python/api/core.pyi: review it, then run with --update',
        },
      ])
    },
    TIMEOUT,
  )

  it(
    "FR-LANG16: given the committed snapshots, when a private module's function used by no public name is changed, then the snapshot is unchanged",
    async () => {
      plantPackage()
      await checkPythonApi(root, { update: true })
      const before = readFileSync(join(root, 'python/api/core.pyi'), 'utf8')
      put(
        'python/core/src/lugos/core/_values.py',
        VALUES.replace(
          'def _halve(value: int) -> int:',
          'def _halve(value: int, by: int = 2) -> int:',
        ),
      )
      put(
        'python/core/src/lugos/core/_private.py',
        '"""Private."""\n\n\ndef triple(value: int) -> int:\n    """Return thrice the value."""\n    return value * 3\n',
      )
      expect(pythonApi(root, 'core')).toBe(before)
      expect(await checkPythonApi(root, { update: false })).toEqual([])
    },
    TIMEOUT,
  )
})

// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG35 (ADR 0018, section 8): every Python file carries the SPDX header lines, every
// pyproject.toml declares CECILL-C, and every Python package ships byte-identical licence copies;
// the git-ignored environments and caches are skipped.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  checkPyproject,
  checkPythonLicenceCopies,
  checkPythonSource,
  PY_COPYRIGHT_HEADER,
  PY_SPDX_HEADER,
  scanPythonTree,
} from '../lib/spdx-languages.ts'

const HEADER = `${PY_COPYRIGHT_HEADER}\n${PY_SPDX_HEADER}\n`
const PACKAGE_MANIFEST = [
  HEADER,
  '[project]',
  'name = "lugos-core"',
  'license = "CECILL-C"',
  'license-files = ["LICENSE", "LICENSE.fr"]',
  '',
].join('\n')
const IGNORED = ['.cache/', 'python/.venv/', 'python/.venv-3.14/']

describe('Python SPDX headers', () => {
  it('accepts the two header lines, after a shebang if there is one', () => {
    expect(checkPythonSource('a.py', `${HEADER}"""Doc."""\n`)).toBeNull()
    expect(checkPythonSource('a.py', `#!/usr/bin/env python3\n${HEADER}`)).toBeNull()
  })

  it('refuses a file with only the licence line, the lines swapped, or TypeScript comments', () => {
    expect(checkPythonSource('a.py', `${PY_SPDX_HEADER}\n`)?.path).toBe('a.py')
    expect(checkPythonSource('a.py', `${PY_SPDX_HEADER}\n${PY_COPYRIGHT_HEADER}\n`)).not.toBeNull()
    expect(
      checkPythonSource(
        'a.py',
        '// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors\n// SPDX-License-Identifier: CECILL-C\n',
      ),
    ).not.toBeNull()
  })

  it('reads the licence of the [project] table only', () => {
    expect(checkPyproject('p.toml', PACKAGE_MANIFEST)).toBeNull()
    expect(checkPyproject('p.toml', "[project]\nlicense = 'CECILL-C'\n")).toBeNull()
    expect(checkPyproject('p.toml', '[project]\nlicense = "MIT"\n')?.path).toBe('p.toml')
    expect(checkPyproject('p.toml', '[tool.x]\nlicense = "CECILL-C"\n[project]\n')).not.toBeNull()
  })
})

describe('the Python tree', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const put = (path: string, content: string | Buffer) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }

  const plant = () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-spdx-py-'))
    put('LICENSE', 'CeCILL-C text\n')
    put('LICENSE.fr', 'Texte CeCILL-C\n')
    put(
      'python/pyproject.toml',
      `${HEADER}[project]\nname = "lugos-workspace"\nlicense = "CECILL-C"\n`,
    )
    put('python/core/pyproject.toml', PACKAGE_MANIFEST)
    put('python/core/LICENSE', 'CeCILL-C text\n')
    put('python/core/LICENSE.fr', 'Texte CeCILL-C\n')
    put('python/core/src/lugos/core/__init__.py', `${HEADER}"""Core."""\n`)
    put('python/core/src/lugos/core/py.typed', '')
    put('python/core/tests/__init__.py', HEADER)
    // Git-ignored: environments, caches and their third-party files are never distributed.
    put('python/.venv/lib/python3.11/site-packages/x/__init__.py', 'X = 1\n')
    put(
      'python/.venv/lib/python3.11/site-packages/x/pyproject.toml',
      '[project]\nlicense = "MIT"\n',
    )
    put('python/.venv-3.14/lib/python3.14/site-packages/y.py', 'Y = 1\n')
    put('.cache/uv/archive-v0/z/z.py', 'Z = 1\n')
  }

  const scan = async () => [
    ...(await scanPythonTree(root, IGNORED)),
    ...(await checkPythonLicenceCopies(root)),
  ]

  it('FR-LANG35: given every Python file with its header, every pyproject.toml in CECILL-C and the licence copies, when check-spdx runs, then it passes with the git-ignored environments and caches skipped', async () => {
    plant()
    expect(await scan()).toEqual([])
  })

  it('FR-LANG35: given a Python source and a test file without the header, when check-spdx runs, then each fails naming the file', async () => {
    plant()
    put('python/core/src/lugos/core/_domain/events.py', '"""Events."""\n')
    put('python/core/tests/test_events.py', `${PY_SPDX_HEADER}\n`)
    expect((await scan()).map(({ path }) => path)).toEqual([
      'python/core/src/lugos/core/_domain/events.py',
      'python/core/tests/test_events.py',
    ])
  })

  it('FR-LANG35: given a pyproject.toml with another licence, when check-spdx runs, then it fails naming the file', async () => {
    plant()
    put('python/core/pyproject.toml', PACKAGE_MANIFEST.replace('"CECILL-C"', '"MIT"'))
    expect(await scan()).toEqual([
      {
        path: 'python/core/pyproject.toml',
        reason: 'must declare license = "CECILL-C" in [project]',
      },
    ])
  })

  it('FR-LANG35: given a licence copy that differs, one missing, and a manifest that does not ship them, when check-spdx runs, then each fails naming the file', async () => {
    plant()
    put('python/core/LICENSE.fr', 'Texte modifié\n')
    put('python/tools/pyproject.toml', PACKAGE_MANIFEST.replace(', "LICENSE.fr"', ''))
    put('python/tools/LICENSE', 'CeCILL-C text\n')
    expect(await scan()).toEqual([
      { path: 'python/core/LICENSE.fr', reason: 'differs from the root LICENSE.fr: copy it again' },
      { path: 'python/tools/LICENSE.fr', reason: 'is missing: copy LICENSE.fr from the root' },
      {
        path: 'python/tools/pyproject.toml',
        reason: 'license-files must list "LICENSE" and "LICENSE.fr"',
      },
    ])
  })
})

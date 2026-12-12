// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The planted tests of py-check and py-test that need the Python tools: ruff and the interpreter of
// python/.venv, and pyright, whose `--verifytypes` asks that interpreter for its search paths. The
// file name does not end in `.test.ts`, so `bun test` does not collect it in the Bun image, which
// has no Python; `scripts/ci-local.sh py-check` runs it in the uv image, with the pinned Bun binary
// copied there by `install` (ADR 0018, section 8).
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  checkPython,
  pyrightViolations,
  ruffViolations,
  scanBannedConstructs,
  verifyTypesViolations,
} from '../lib/python-check.ts'
import { runPythonTests } from '../lib/python-test.ts'

const REPOSITORY = join(import.meta.dirname, '..', '..')
const TIMEOUT = 60_000

let root = ''
afterEach(() => rmSync(root, { recursive: true, force: true }))

const put = (path: string, content: string) => {
  mkdirSync(join(root, path, '..'), { recursive: true })
  writeFileSync(join(root, path), content)
}

/**
 * A clean package `lugos.core` with the repository's ruff and pyright settings, and a virtual
 * environment whose `.pth` file installs it, as `uv sync` installs an editable package.
 */
function plantPackage(): void {
  root = mkdtempSync(join(tmpdir(), 'lugos-py-check-'))
  mkdirSync(join(root, 'python'))
  for (const file of ['pyproject.toml', 'pyrightconfig.json']) {
    copyFileSync(join(REPOSITORY, 'python', file), join(root, 'python', file))
  }
  put('python/core/pyproject.toml', '[project]\nname = "lugos-core"\nversion = "0.1.0"\n')
  put(
    'python/core/src/lugos/core/__init__.py',
    '"""The planted core."""\n\nfrom lugos.core._values import double\n\n__all__ = ["double"]\n',
  )
  put(
    'python/core/src/lugos/core/_values.py',
    '"""Values."""\n\n\ndef double(value: int) -> int:\n    """Return twice the value."""\n    return value * 2\n',
  )
  put('python/core/src/lugos/core/py.typed', '')
  put('python/core/tests/__init__.py', '"""Tests."""\n')
  put(
    'python/core/tests/test_values.py',
    [
      '"""Tests of double."""',
      '',
      'import unittest',
      '',
      'from lugos.core import double',
      '',
      '',
      'class DoubleTest(unittest.TestCase):',
      '    """double."""',
      '',
      '    def test_doubles(self) -> None:',
      '        """Doubles a value."""',
      '        self.assertEqual(double(2), 4)',
      '',
    ].join('\n'),
  )
  const venv = spawnSync('python3', ['-m', 'venv', '--without-pip', join(root, 'python/.venv')])
  expect(venv.status, String(venv.stderr)).toBe(0)
  const sitePackages = join(root, 'python/.venv/lib/python3.11/site-packages')
  writeFileSync(join(sitePackages, '_lugos_core.pth'), `${join(root, 'python/core/src')}\n`)
}

const check = () => [
  ...ruffViolations(root),
  ...pyrightViolations(root),
  ...verifyTypesViolations(root, 'lugos.core'),
]

describe('py-check on planted trees', () => {
  it(
    'FR-LANG14: given a clean planted package, when ruff, pyright strict and pyright --verifytypes run, then they pass with no diagnostic',
    () => {
      plantPackage()
      expect(check()).toEqual([])
    },
    TIMEOUT,
  )

  it(
    'FR-LANG14: given a public name without docstring, when py-check runs, then it fails naming the file',
    () => {
      plantPackage()
      put(
        'python/core/src/lugos/core/_values.py',
        '"""Values."""\n\n\ndef double(value: int) -> int:\n    return value * 2\n',
      )
      const violations = check()
      expect(new Set(violations.map(({ path }) => path))).toEqual(
        new Set(['python/core/src/lugos/core/_values.py']),
      )
      // ruff's docstring rules skip private modules (`_values`); the public name is lugos.core's,
      // and pyright --verifytypes reports it.
      expect(violations.map(({ reason }) => reason)).toContain(
        'line 3: warning: No docstring found for function "lugos.core.double" [lugos.core]',
      )
    },
    TIMEOUT,
  )

  it(
    'FR-LANG14: given an import pyright cannot resolve, when py-check runs, then it fails naming the file',
    () => {
      plantPackage()
      put(
        'python/core/tests/test_missing.py',
        '"""Tests."""\n\nimport lugos.absent\n\nprint(lugos.absent)\n',
      )
      const violations = check()
      expect(new Set(violations.map(({ path }) => path))).toEqual(
        new Set(['python/core/tests/test_missing.py']),
      )
      expect(violations.map(({ reason }) => reason)).toContain(
        'line 3: error: Import "lugos.absent" could not be resolved (reportMissingImports)',
      )
    },
    TIMEOUT,
  )

  it(
    'FR-LANG14: given a public function whose return type is unknown, when py-check runs, then pyright --verifytypes fails naming the file',
    () => {
      plantPackage()
      put(
        'python/core/src/lugos/core/_values.py',
        '"""Values."""\n\n\ndef double(value: int):\n    """Return twice the value."""\n    return value * 2\n',
      )
      const violations = check()
      expect(new Set(violations.map(({ path }) => path))).toEqual(
        new Set(['python/core/src/lugos/core/_values.py']),
      )
      expect(
        violations.some(
          ({ reason }) =>
            reason.includes('Return type annotation is missing') && reason.endsWith('[lugos.core]'),
        ),
      ).toBe(true)
    },
    TIMEOUT,
  )

  // A ported test's docstring starts with the reference title, verbatim (ADR 0018, section 4), and
  // some reference titles start in lower case; ruff's D403 stays on for every source file.
  it(
    'given a test docstring that starts in lower case, as a verbatim reference title may, when ruff runs, then it passes',
    () => {
      plantPackage()
      put(
        'python/core/tests/test_values.py',
        [
          '"""Tests of double."""',
          '',
          'import unittest',
          '',
          'from lugos.core import double',
          '',
          '',
          'class DoubleTest(unittest.TestCase):',
          '    """double."""',
          '',
          '    def test_doubles(self) -> None:',
          '        """given a value, when it is doubled, then it is twice the value"""',
          '        self.assertEqual(double(2), 4)',
          '',
        ].join('\n'),
      )
      expect(ruffViolations(root)).toEqual([])
    },
    TIMEOUT,
  )

  it(
    'given a source docstring that starts in lower case, when ruff runs, then D403 still fails naming the file',
    () => {
      plantPackage()
      put(
        'python/core/src/lugos/core/_values.py',
        '"""Values."""\n\n\ndef double(value: int) -> int:\n    """return twice the value."""\n    return value * 2\n',
      )
      const violations = ruffViolations(root)
      expect(new Set(violations.map(({ path }) => path))).toEqual(
        new Set(['python/core/src/lugos/core/_values.py']),
      )
      expect(violations.some(({ reason }) => reason.includes('D403'))).toBe(true)
    },
    TIMEOUT,
  )

  /** Replaces the planted package's public names with `names`, defined in `_values.py`. */
  const plantValues = (names: readonly string[], source: string) => {
    put('python/core/src/lugos/core/_values.py', source)
    put(
      'python/core/src/lugos/core/__init__.py',
      `"""The planted core."""\n\nfrom lugos.core._values import ${names.join(', ')}\n\n__all__ = [${names.map((name) => `"${name}"`).join(', ')}]\n`,
    )
  }
  const OFFLINE_CASE = [
    '"""Values."""',
    '',
    'import unittest',
    '',
    '',
    'class OfflineTestCase(unittest.TestCase):',
    '    """The base of a test case."""',
    '',
  ]

  it(
    'given a public class deriving from a standard-library class, when pyright --verifytypes runs, then it judges the lugos symbols and not the members the class inherits',
    () => {
      plantPackage()
      // lugos.testing's offline test cases derive from unittest's (ADR 0018, section 6), whose
      // typeshed stubs have no docstrings (maintainer, 4 Dec: only lugos.* symbols are counted).
      plantValues(['OfflineTestCase'], OFFLINE_CASE.join('\n'))
      expect(verifyTypesViolations(root, 'lugos.core')).toEqual([])
    },
    TIMEOUT,
  )

  it(
    'given that class without a docstring, when pyright --verifytypes runs, then it still fails naming the class',
    () => {
      plantPackage()
      plantValues(
        ['OfflineTestCase'],
        OFFLINE_CASE.filter((line) => !line.includes('base of')).join('\n'),
      )
      const violations = verifyTypesViolations(root, 'lugos.core')
      // pyright reports a class's docstring on the symbol, with no file: the reason names it.
      expect(violations.map(({ reason }) => reason)).toContain(
        'warning: No docstring found for class "lugos.core.OfflineTestCase" [lugos.core]',
      )
    },
    TIMEOUT,
  )

  it(
    'given a public class deriving from a partly unannotated external class, when pyright --verifytypes runs, then it still fails on the base class',
    () => {
      plantPackage()
      const sitePackages = join(root, 'python/.venv/lib/python3.11/site-packages')
      // A typed external package (py.typed) whose base class has an unannotated method.
      mkdirSync(join(sitePackages, 'extpkg'))
      writeFileSync(join(sitePackages, 'extpkg/py.typed'), '')
      writeFileSync(
        join(sitePackages, 'extpkg/__init__.py'),
        'class Base:\n    def get(self, x):\n        return x\n',
      )
      plantValues(
        ['Wrapped'],
        '"""Values."""\n\nimport extpkg\n\n\nclass Wrapped(extpkg.Base):\n    """A wrapped base."""\n',
      )
      const violations = verifyTypesViolations(root, 'lugos.core')
      expect(
        violations.some(({ reason }) =>
          reason.includes('Type of base class "extpkg.Base" is partially unknown'),
        ),
        JSON.stringify(violations),
      ).toBe(true)
    },
    TIMEOUT,
  )

  it(
    'given a public function returning a partly unannotated external class, when the graph lists that third-party package for the distribution, then pyright --verifytypes passes it and still fails on the distribution’s own unknown types; without the entry it fails on the function too (ADR 0029, Q6)',
    () => {
      plantPackage()
      const sitePackages = join(root, 'python/.venv/lib/python3.11/site-packages')
      mkdirSync(join(sitePackages, 'extpkg'))
      writeFileSync(join(sitePackages, 'extpkg/py.typed'), '')
      writeFileSync(
        join(sitePackages, 'extpkg/__init__.py'),
        'class Base:\n    def get(self, x):\n        return x\n',
      )
      const head = '"""Values."""\n\nimport extpkg\n\n\n'
      const make = 'def make() -> extpkg.Base:\n    """Make a base."""\n    return extpkg.Base()\n'
      const graph = (python: readonly string[]) =>
        put(
          'dependency-graph.json',
          JSON.stringify({ packages: { '@lugos/core': { lugos: [], test: [], python } } }),
        )
      const reasons = () => verifyTypesViolations(root, 'lugos.core').map(({ reason }) => reason)

      plantValues(['make'], `${head}${make}`)
      graph([])
      expect(reasons().some((reason) => reason.includes('partially unknown'))).toBe(true)
      graph(['extpkg'])
      expect(reasons()).toEqual([])

      const own = [
        'def parameter(value) -> int:\n    """Lack a type."""\n    return 1\n',
        'def items() -> list:\n    """Return unknown items."""\n    return []\n',
        'class Own(extpkg.Base):\n    """A base of ours."""\n\n    def put(self, x) -> None:\n        """Lack a type."""\n',
      ]
      plantValues(['Own', 'items', 'make', 'parameter'], [`${head}${make}`, ...own].join('\n\n'))
      const found = reasons()
      for (const fault of [
        'parameter "value"',
        'Return type is partially unknown',
        'parameter "x"',
      ]) {
        expect(
          found.some((reason) => reason.includes(fault)),
          `${fault}: ${JSON.stringify(found)}`,
        ).toBe(true)
      }
      expect(found.some((reason) => reason.includes('extpkg'))).toBe(false)
    },
    TIMEOUT,
  )

  it(
    'given a public function returning a type from an unresolved import, when pyright --verifytypes runs, then it still fails naming the file',
    () => {
      plantPackage()
      plantValues(
        ['make'],
        '"""Values."""\n\nfrom absent_module import Thing\n\n\ndef make() -> Thing:\n    """Make a thing."""\n    return Thing()\n',
      )
      const violations = verifyTypesViolations(root, 'lugos.core')
      expect(violations.length, JSON.stringify(violations)).toBeGreaterThan(0)
      expect(violations.map(({ path }) => path)).toContain('python/core/src/lugos/core/_values.py')
    },
    TIMEOUT,
  )

  it(
    'FR-LANG14: given a package pyright cannot resolve from python/.venv, when py-check runs, then it fails',
    () => {
      plantPackage()
      rmSync(join(root, 'python/.venv/lib/python3.11/site-packages/_lugos_core.pth'))
      expect(verifyTypesViolations(root, 'lugos.core')).toEqual([
        {
          path: 'python/.venv',
          reason:
            'pyright cannot resolve lugos.core: is it installed in python/.venv? Run scripts/ci-local.sh install',
        },
      ])
    },
    TIMEOUT,
  )

  it(
    'FR-LANG14: given violations in two packages, when checkPython runs the pyright processes at once (lugos-270), then it lists the violations the tools find one after another, in the same order',
    async () => {
      plantPackage()
      // A second package, lugos.rag, installed as core is, whose public name has no docstring.
      put('python/rag/pyproject.toml', '[project]\nname = "lugos-rag"\nversion = "0.1.0"\n')
      put(
        'python/rag/src/lugos/rag/__init__.py',
        '"""The planted rag."""\n\nfrom lugos.rag._split import split\n\n__all__ = ["split"]\n',
      )
      put(
        'python/rag/src/lugos/rag/_split.py',
        '"""Split."""\n\n\ndef split(text: str) -> list[str]:\n    return text.split()\n',
      )
      put('python/rag/src/lugos/rag/py.typed', '')
      const sitePackages = join(root, 'python/.venv/lib/python3.11/site-packages')
      writeFileSync(join(sitePackages, '_lugos_rag.pth'), `${join(root, 'python/rag/src')}\n`)
      // In core, a strict error for pyright and a public name without docstring.
      put(
        'python/core/src/lugos/core/_values.py',
        '"""Values."""\n\n\ndef double(value: int) -> int:\n    return value * "2"\n',
      )
      const oneAfterAnother = [
        ...ruffViolations(root),
        ...(await scanBannedConstructs(root)),
        ...pyrightViolations(root),
        ...verifyTypesViolations(root, 'lugos.core'),
        ...verifyTypesViolations(root, 'lugos.rag'),
      ]
      // Each tool finds something: pyright strict in core, --verifytypes in both packages.
      const found = (test: (reason: string) => boolean) =>
        oneAfterAnother.some(({ reason }) => test(reason))
      expect(found((reason) => !reason.includes('[lugos.') && reason.includes('error:'))).toBe(true)
      expect(found((reason) => reason.endsWith(' [lugos.core]'))).toBe(true)
      expect(found((reason) => reason.endsWith(' [lugos.rag]'))).toBe(true)
      expect(await checkPython(root)).toEqual(oneAfterAnother)
    },
    TIMEOUT,
  )
})

describe('py-test on planted trees', () => {
  /** The repository's python/.venv (it has coverage); the planted tests put src/ on sys.path. */
  const plantTests = (directory: string, body: string) => {
    put(`python/${directory}/pyproject.toml`, `[project]\nname = "lugos-${directory}"\n`)
    put(
      `python/${directory}/src/lugos_${directory}_planted.py`,
      '"""Planted."""\n\n\ndef used() -> int:\n    """Used."""\n    return 1\n\n\ndef unused(flag: bool) -> int:\n    """Never called."""\n    if flag:\n        return 2\n    return 3\n',
    )
    put(
      `python/${directory}/tests/__init__.py`,
      '"""Tests."""\n\nimport pathlib\nimport sys\n\nsys.path.insert(0, str(pathlib.Path(__file__).parents[1] / "src"))\n',
    )
    put(`python/${directory}/tests/test_planted.py`, body)
  }
  const passing = (directory: string) =>
    `import unittest\n\nimport lugos_${directory}_planted\n\n\nclass T(unittest.TestCase):\n    def test_used(self) -> None:\n        self.assertEqual(lugos_${directory}_planted.used(), 1)\n`

  const plantTree = () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-py-test-'))
    mkdirSync(join(root, 'python'))
    symlinkSync(join(REPOSITORY, 'python/.venv'), join(root, 'python/.venv'))
  }

  it(
    'given a package whose tests pass and one whose test fails, when py-test runs, then it fails naming the second',
    async () => {
      plantTree()
      plantTests('rag', passing('rag'))
      plantTests('evals', passing('evals').replace('used(), 1', 'used(), 2'))
      const result = await runPythonTests(root, { environment: '.venv', coverage: false })
      expect(result).toEqual({
        packages: ['evals', 'rag'],
        failures: ['python/evals: the tests failed (exit 1)'],
      })
    },
    TIMEOUT,
  )

  it(
    'given a covered package below the coverage thresholds, when py-test runs with coverage, then it fails naming the package',
    async () => {
      plantTree()
      plantTests('core', passing('core'))
      const result = await runPythonTests(root, { environment: '.venv', coverage: true })
      expect(result.packages).toEqual(['core'])
      expect(result.failures).toEqual([
        'python/core: line coverage 50 % is below 90 %',
        'python/core: branch coverage 0 % is below 85 %',
      ])
    },
    TIMEOUT,
  )
})

// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG38 (ADR 0018, section 9): the size report covers the Python packages with their own
// counting rules and targets, and the TypeScript report stays as it was.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { formatSizes, measureWorkspace, SIZE_TARGETS } from '../lib/size.ts'
import {
  countPythonCodeLines,
  formatLanguageSizes,
  measurePython,
  SIZE_TARGETS_PY,
} from '../lib/size-languages.ts'

describe('countPythonCodeLines', () => {
  it('skips blank lines, comment lines and the module, class and function docstrings', () => {
    const source = [
      '"""Module docstring,',
      'on two lines."""',
      '',
      '# a comment',
      'import json  # trailing comments do not hide code',
      '',
      '',
      'class Run:',
      "    '''Class docstring.'''",
      '',
      '    def stop(self) -> None:',
      '        r"""Method docstring."""',
      '        return None',
      '',
      '',
      'async def main(',
      '    value: int,',
      ') -> int:',
      '    """Function docstring',
      '',
      '    with a blank line.',
      '    """',
      '    return value',
      '',
    ].join('\n')
    // import, class, def stop, return None, async def (3 lines), return value
    expect(countPythonCodeLines(source)).toBe(8)
  })

  it('counts a string that is not the first statement of its block, and every line of it', () => {
    const source = [
      'def f() -> str:',
      '    x = 1',
      '    """not a docstring"""',
      '    return """a',
      '',
      'b"""',
    ].join('\n')
    expect(countPythonCodeLines(source)).toBe(6)
  })

  it('does not take a hash inside a string for a comment, nor a string in a body for a docstring', () => {
    const source = ['url = "http://x#y"', 'if url:', '    "kept"', 'TEXT = f"{url}"'].join('\n')
    expect(countPythonCodeLines(source)).toBe(4)
  })

  it('counts a one-line function and a decorated one', () => {
    const source = ['@decorator', 'def f() -> int: return 1', 'x = 2'].join('\n')
    expect(countPythonCodeLines(source)).toBe(3)
  })
})

describe('Python size report', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const put = (path: string, content: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }

  const plant = () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-size-py-'))
    put('packages/core/package.json', JSON.stringify({ name: '@lugos/core', files: ['src'] }))
    put('packages/core/src/index.ts', 'export const a = 1\n')
    put('python/pyproject.toml', '[project]\nname = "lugos-workspace"\n')
    put('python/core/pyproject.toml', '[project]\nname = "lugos-core"\n')
    put('python/core/src/lugos/core/__init__.py', '"""Core."""\n\nVALUE = 1\nOTHER = 2\n')
    put('python/core/src/lugos/core/_domain/events.py', 'def f() -> int:\n    return 1\n')
    put('python/core/tests/test_core.py', 'import unittest\nX = 1\nY = 2\n')
    put('python/tools/pyproject.toml', '[project]\nname = "lugos-tools"\n')
    put('python/tools/src/lugos/tools/__init__.py', 'A = 1\nB = 2\nC = 3\n')
    put('python/.venv/lib/python3.11/site-packages/x/__init__.py', 'X = 1\n')
  }

  it('FR-LANG38: given Python packages, when the size report runs, then each is reported with its non-test lines and its target from SIZE_TARGETS_PY', async () => {
    plant()

    const sizes = await measurePython(root, { core: 4, tools: 650 })

    expect(sizes).toEqual([
      { language: 'python', name: 'lugos-core', directory: 'core', lines: 4, target: 4 },
      { language: 'python', name: 'lugos-tools', directory: 'tools', lines: 3, target: 650 },
    ])
    expect(formatLanguageSizes(sizes)).toEqual({
      report: [
        'python lugos-core: 4 non-test lines (target 4)',
        'python lugos-tools: 3 non-test lines (target 650)',
      ],
      warnings: [],
    })
  })

  it('FR-LANG38: given a Python package planted above its target, when the size report runs, then it gets the over-target warning', async () => {
    plant()

    const { warnings } = formatLanguageSizes(await measurePython(root, { core: 3 }))

    expect(warnings).toEqual([
      'python lugos-core has 4 non-test lines, above its target of 3 (NFR-3)',
    ])
  })

  it('FR-LANG38: given a tree with Python packages, when the TypeScript sizes are measured, then they are exactly those of the tree without them', async () => {
    plant()
    const withPython = formatSizes(await measureWorkspace(root, SIZE_TARGETS))
    rmSync(join(root, 'python'), { recursive: true })

    expect(withPython).toEqual(formatSizes(await measureWorkspace(root, SIZE_TARGETS)))
  })

  it('FR-LANG38: the Python targets are the maintainer’s D5 numbers for wave 1 and his wave-2 numbers of 5 Dec (FR-LANG30)', () => {
    // Wave 3 beside them, the maintainer's Q3 of 7 Dec (amended in M18 T1, ADR 0021 §2; decisions, 7 Dec, "Maintainer: M18 approved").
    const wave3 = { context: 320, models: 500, governance: 1750 }
    // Wave 4, the maintainer's Q2 of 10 Dec, registered whole by T1 (amended in M19 T1, ADR 0024 §5; decisions, 10 Dec, "Maintainer: M19 approved").
    const wave4 = { a2ui: 700, 'ag-ui': 1900, mcp: 1200, a2a: 850 }
    // Core raised to 3,600 for the media port, the maintainer's Q2 of 10 Dec (amended in M21 T1, ADR 0026 §11; decisions, 10 Dec, "Maintainer: M21 approved").
    // Testing raised to 3,100 for the run-handle contract, the maintainer's answer of 11 Dec (ADR 0028 §4; decisions, 11 Dec, "Maintainer: lugos-9tm.16 testing size (ADR 0028 §4)").
    // Wave 5, the maintainer's Q3 of 12 Dec (amended in M23 T1, ADR 0029 §9; decisions, 12 Dec, "Maintainer: M23 approved").
    const wave5 = { fastapi: 250 }
    expect(SIZE_TARGETS_PY).toEqual({
      ...{
        core: 3600,
        testing: 3100,
        'provider-http': 2200,
        tools: 650,
        hitl: 1900,
        rag: 650,
        evals: 2000,
        otel: 950,
      },
      ...wave3,
      ...wave4,
      ...wave5,
    })
  })
})

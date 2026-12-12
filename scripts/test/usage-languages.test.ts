// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The Python rules of check-usage (FR-LANG44, ADR 0018, section 8): every name of a package's
// `__all__` is used by a usage test of its package or excluded with a reason.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { presentWave3, presentWave4, presentWave5 } from '../lib/parity.ts'
import { checkPythonUsage } from '../lib/usage-python.ts'

const ROOT = join(import.meta.dirname, '..', '..')

let root = ''
afterEach(() => rmSync(root, { recursive: true, force: true }))

const put = (path: string, content: string) => {
  mkdirSync(join(root, path, '..'), { recursive: true })
  writeFileSync(join(root, path), content)
}

/** A package `lugos.tools` with three public names, two of them shown by its usage test. */
function plant(names: readonly string[]): void {
  root = mkdtempSync(join(tmpdir(), 'lugos-py-usage-'))
  put('python/tools/pyproject.toml', '[project]\nname = "lugos-tools"\n')
  put(
    'python/tools/src/lugos/tools/__init__.py',
    `"""Tools."""\n\n__all__ = [${names.map((name) => `"${name}"`).join(', ')}]\n`,
  )
  put(
    'python/tools/tests/usage/test_define_a_tool.py',
    [
      '"""Task: define a tool."""',
      '',
      'import lugos.tools as tools',
      'from lugos.tools import define_tool, retrying as retry',
      '',
      'tool = retry(define_tool(name="t"))',
      'policy = tools.RetryPolicy(max_retries=1)',
      '',
    ].join('\n'),
  )
}

describe('check-usage over Python', () => {
  it('FR-LANG44: given check-usage over Python, when it runs on the tree, then every exported name is used by a usage test of its language or listed with a reason in tests/usage/exclusions.json', () => {
    const { rows, problems } = checkPythonUsage(ROOT)
    expect(problems).toEqual([])
    // With each wave-3 package whose directory exists (amended in M18 T1, ADR 0021 §2; decisions, 7 Dec, "Maintainer: M18 approved").
    const wave3 = presentWave3(ROOT, 'python').map((name) => `python/${name}`)
    // With each wave-4 package whose directory exists (amended in M19 T1, ADR 0024 §5; decisions, 10 Dec, "Maintainer: M19 approved").
    const wave4 = presentWave4(ROOT).map((name) => `python/${name}`)
    expect(rows.map((row) => row.package)).toEqual(
      [
        ...[
          'python/core',
          'python/evals',
          'python/hitl',
          'python/otel',
          'python/provider-http',
          'python/rag',
          'python/testing',
          'python/tools',
        ],
        ...wave3,
        ...wave4,
        // With each wave-5 package whose directory exists (amended in M23 T1, ADR 0029 §9; decisions, 12 Dec, "Maintainer: M23 approved").
        ...presentWave5(ROOT, 'python').map((name) => `python/${name}`),
      ].sort(),
    )
    expect(rows.flatMap((row) => row.missing)).toEqual([])
    expect(rows.find((row) => row.package === 'python/core')?.used).toContain('define_agent')
  })

  it("FR-LANG44: given a name added to a package's __all__, used by no usage test and not excluded, when check-usage runs, then it fails naming the package and the name", () => {
    plant(['RetryPolicy', 'define_tool', 'retrying'])
    expect(checkPythonUsage(root)).toEqual({
      rows: [
        {
          package: 'python/tools',
          used: ['RetryPolicy', 'define_tool', 'retrying'],
          excluded: [],
          missing: [],
        },
      ],
      problems: [],
    })
    plant(['RetryPolicy', 'define_tool', 'retrying', 'todo_tool'])
    expect(checkPythonUsage(root).problems).toEqual([
      'python/tools: todo_tool is in __all__ but no usage test under python/tools/tests/usage uses it, and tests/usage/exclusions.json gives no reason',
    ])
  })

  it('FR-LANG44: given an exclusion with a reason, an exclusion without one and an exclusion of a name not in __all__, when check-usage runs, then the first counts as excluded and the others fail', () => {
    plant(['RetryPolicy', 'define_tool', 'retrying', 'todo_tool', 'agent_tool'])
    put(
      'python/tools/tests/usage/exclusions.json',
      JSON.stringify({ todo_tool: 'Shown by the core usage tests.', agent_tool: ' ', gone: 'x' }),
    )
    const { rows, problems } = checkPythonUsage(root)
    expect(rows[0]?.excluded).toEqual([
      { name: 'todo_tool', reason: 'Shown by the core usage tests.' },
    ])
    expect(problems).toEqual([
      'python/tools: agent_tool is in __all__ but no usage test under python/tools/tests/usage uses it, and tests/usage/exclusions.json gives no reason',
      'python/tools: tests/usage/exclusions.json excludes gone, which is not in __all__',
    ])
  })
})

// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG36 (ADR 0018, section 8; B3): check-criteria reads the titles of the language
// implementations' tests. A milestone whose specification carries `**Implementations:**` may have
// its criteria covered by them; for every other milestone a title is checked for existence only.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseImplementations, runLanguageCriteriaCheck } from '../lib/criteria-languages.ts'

type Spec = { name: string; status: string; ids: string[]; implementations?: string }

const plan = (milestones: readonly Spec[]) =>
  milestones
    .flatMap(({ name, status, ids, implementations }) => [
      `## ${name} — specification`,
      '',
      `**Status:** ${status}`,
      '',
      ...(implementations === undefined ? [] : [`**Implementations:** ${implementations}`, '']),
      '### Criteria',
      '',
      '| ID | Given | When | Then | Task |',
      '|---|---|---|---|---|',
      ...ids.map((id) => `| ${id} | a | b | c | T1 |`),
      '',
    ])
    .join('\n')

const tsTest = (title: string) =>
  `// SPDX-FileCopyrightText: x\nimport { it } from 'vitest'\nit('${title}', () => {})\n`

/** A Python test module whose test carries `title` as its docstring. */
const pyTest = (title: string, ports = 'none') =>
  [
    `# Ports: ${ports}`,
    '"""Tests."""',
    '',
    'from lugos.testing import OfflineTestCase',
    '',
    '',
    'class ATest(OfflineTestCase):',
    '    """Tests."""',
    '',
    '    def test_it(self) -> None:',
    `        """${title}"""`,
    '',
  ].join('\n')

/** A Rust test file whose test carries `title` as its first `///` paragraph. */
const rsTest = (title: string, ports = 'none') =>
  [`//! Ports: ${ports}`, '', `/// ${title}`, '#[test]', 'fn it() {}', ''].join('\n')

let root = ''
afterEach(() => {
  if (root !== '') rmSync(root, { recursive: true, force: true })
  root = ''
})

function repository(planText: string, files: Readonly<Record<string, string>>): string {
  if (root !== '') rmSync(root, { recursive: true, force: true })
  root = mkdtempSync(join(tmpdir(), 'lugos-criteria-languages-'))
  const put = (path: string, content: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  put('docs/context/plan.md', planText)
  for (const [path, content] of Object.entries(files)) put(path, content)
  return root
}

const M14 = { name: 'M14', status: 'in exit', ids: ['FR-GOV2'] }
const M15 = { name: 'M15', status: 'in exit', ids: ['FR-LANG3'], implementations: 'python, rust' }

describe('check-criteria over the language implementations', () => {
  it('FR-LANG36: given check-criteria, M15 carrying the line **Implementations:** python, rust and M14 not, when a Python title starting with an ID no Criteria table lists is planted, M15 is in exit with one criterion covered only by a Python test, and an M14 criterion has only a Python test, then the unknown ID fails, the M15 criterion counts as covered, and the M14 criterion is reported missing', async () => {
    const unknown = await runLanguageCriteriaCheck(
      repository(plan([M14, M15]), {
        'packages/governance/test/a.test.ts': tsTest('FR-GOV2: given, when, then'),
        'python/core/tests/test_a.py': pyTest('FR-LANG3: given, when, then'),
        'python/core/tests/unit/test_b.py': pyTest('FR-LANG99: given, when, then'),
      }),
    )
    expect(unknown.exitCode).toBe(1)
    expect(unknown.err).toEqual([
      'criteria: test "FR-LANG99: given, when, then" names FR-LANG99, which no Criteria table lists',
    ])

    const covered = await runLanguageCriteriaCheck(
      repository(plan([M14, M15]), {
        'packages/governance/test/a.test.ts': tsTest('FR-GOV2: given, when, then'),
        'python/core/tests/test_a.py': pyTest('FR-LANG3: given, when, then'),
      }),
    )
    expect(covered.err).toEqual([])
    expect(covered.exitCode).toBe(0)
    expect(covered.out).toContain('criteria: M15 (in exit): 1/1 covered')

    const reference = await runLanguageCriteriaCheck(
      repository(plan([M14, M15]), {
        'python/core/tests/test_a.py': pyTest('FR-LANG3: given, when, then'),
        'python/core/tests/test_gov.py': pyTest('FR-GOV2: given, when, then'),
      }),
    )
    expect(reference.exitCode).toBe(1)
    expect(reference.err).toEqual([
      'criteria: M14 (in exit): FR-GOV2 has no test named "FR-GOV2: …"',
    ])
  })

  it('reads the titles of ported and implementation modules alike, and ignores a title with no ID prefix', async () => {
    const result = await runLanguageCriteriaCheck(
      repository(plan([{ ...M15, status: 'in exit', ids: ['FR-LANG3', 'FR-C1'] }]), {
        'python/core/tests/acceptance/test_text_run.py': pyTest(
          'FR-C1: given, when, then',
          'packages/core/test/acceptance/text-run.test.ts',
        ),
        'python/testing/tests/test_canonical.py': pyTest('FR-LANG3: given, when, then'),
        'python/tools/tests/test_package.py': pyTest('The package ships py.typed.'),
      }),
    )
    expect(result.err).toEqual([])
    expect(result.out).toContain('criteria: M15 (in exit): 2/2 covered')
  })
})

describe('check-criteria over the Rust implementation', () => {
  it('FR-LANG36: given check-criteria, M15 carrying the line **Implementations:** python, rust and M14 not, when a Rust title starting with an ID no Criteria table lists is planted, M15 is in exit with one criterion covered only by a Rust test, and an M14 criterion has only a Rust test, then the unknown ID fails, the M15 criterion counts as covered, and the M14 criterion is reported missing', async () => {
    const unknown = await runLanguageCriteriaCheck(
      repository(plan([M14, M15]), {
        'packages/governance/test/a.test.ts': tsTest('FR-GOV2: given, when, then'),
        'rust/core/tests/conformance_a.rs': rsTest('FR-LANG3: given, when, then'),
        'rust/testing/tests/unit_b.rs': rsTest('FR-LANG98: given, when, then'),
      }),
    )
    expect(unknown.exitCode).toBe(1)
    expect(unknown.err).toEqual([
      'criteria: test "FR-LANG98: given, when, then" names FR-LANG98, which no Criteria table lists',
    ])

    const covered = await runLanguageCriteriaCheck(
      repository(plan([M14, M15]), {
        'packages/governance/test/a.test.ts': tsTest('FR-GOV2: given, when, then'),
        'rust/core/tests/conformance_a.rs': rsTest('FR-LANG3: given, when, then'),
      }),
    )
    expect(covered.err).toEqual([])
    expect(covered.exitCode).toBe(0)
    expect(covered.out).toContain('criteria: M15 (in exit): 1/1 covered')

    const reference = await runLanguageCriteriaCheck(
      repository(plan([M14, M15]), {
        'rust/core/tests/conformance_a.rs': rsTest('FR-LANG3: given, when, then'),
        'rust/core/tests/unit_gov.rs': rsTest('FR-GOV2: given, when, then'),
      }),
    )
    expect(reference.exitCode).toBe(1)
    expect(reference.err).toEqual([
      'criteria: M14 (in exit): FR-GOV2 has no test named "FR-GOV2: …"',
    ])
  })
})

describe('check-criteria over the container checks', () => {
  it('FR-LANG36: given M15 in exit, when its criterion is covered only by a test of a scripts/test/*.check.ts file (a check that rs-check or py-check runs in its container), then the criterion counts as covered, an unknown ID there fails, and a .check.ts file outside scripts/test covers nothing', async () => {
    const check = (title: string) =>
      `// SPDX-FileCopyrightText: x\nimport { it } from 'vitest'\nit(\n  '${title}',\n  async () => {},\n)\n`
    const covered = await runLanguageCriteriaCheck(
      repository(plan([M15]), {
        'scripts/test/rust-tools.check.ts': check('FR-LANG3: given, when, then'),
      }),
    )
    expect(covered.err).toEqual([])
    expect(covered.exitCode).toBe(0)
    expect(covered.out).toContain('criteria: M15 (in exit): 1/1 covered')

    const unknown = await runLanguageCriteriaCheck(
      repository(plan([M15]), {
        'scripts/test/rust-tools.check.ts': check('FR-LANG3: given, when, then'),
        'scripts/test/python-api.check.ts': check('FR-NOPE1: given, when, then'),
      }),
    )
    expect(unknown.exitCode).toBe(1)
    expect(unknown.err.join('\n')).toContain('FR-NOPE1')

    const elsewhere = await runLanguageCriteriaCheck(
      repository(plan([M15]), {
        'examples/a/b.check.ts': check('FR-LANG3: given, when, then'),
      }),
    )
    expect(elsewhere.exitCode).toBe(1)
    expect(elsewhere.err).toEqual([
      'criteria: M15 (in exit): FR-LANG3 has no test named "FR-LANG3: …"',
    ])
  })
})

describe('parseImplementations', () => {
  it('reads the languages of each milestone that carries the line, and none for the others', () => {
    expect(parseImplementations(plan([M14, M15]))).toEqual(new Map([['M15', ['python', 'rust']]]))
  })
})

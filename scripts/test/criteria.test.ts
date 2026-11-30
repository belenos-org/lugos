// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-A3: every criterion of a milestone in exit has a test named `<ID>:` (ADR 0003, section 5).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  checkCriteria,
  collectTestNames,
  maskSource,
  parseMilestones,
  runCriteriaCheck,
} from '../lib/criteria.ts'

const HEADER = '// SPDX-License-Identifier: CECILL-C'
/** The opening of a template substitution, built so that fixtures can contain it literally. */
const OPEN = ['$', '{'].join('')

type Spec = { name: string; status?: string; ids: readonly string[] }

/** Builds a plan.md with an M0 section and the given milestone specifications. */
function plan(specs: readonly Spec[]): string {
  const sections = specs.map(({ name, status, ids }) =>
    [
      `## ${name} — specification (proposed on 2026-11-29)`,
      '',
      ...(status === undefined ? [] : [`**Status:** ${status}`, '']),
      '### Criteria',
      '',
      '| ID | Given | When | Then |',
      '|---|---|---|---|',
      ...ids.map((id) => `| ${id} | a given | a when | a then |`),
      '',
      '### Non-functional requirements',
      '',
      '- **NFR-1.** Not a criterion.',
      '',
    ].join('\n'),
  )
  return [
    '# Plan',
    '',
    '## M0 — specification (approved)',
    '',
    '### Criteria',
    '',
    '| ID | Given | When | Then |',
    '|---|---|---|---|',
    '| FR-1 | a | b | c |',
    '',
    ...sections,
    '## Way of working',
    '',
    '| ID | Not | Criteria |',
    '|---|---|---|',
    '| X-1 | a | b |',
    '',
  ].join('\n')
}

let root = ''
afterEach(() => {
  if (root !== '') rmSync(root, { recursive: true, force: true })
  root = ''
})

function repository(planText: string, files: Readonly<Record<string, string>>): string {
  root = mkdtempSync(join(tmpdir(), 'lugos-criteria-'))
  const put = (path: string, content: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  put('docs/context/plan.md', planText)
  for (const [path, content] of Object.entries(files)) put(path, content)
  return root
}

describe('FR-A3 acceptance', () => {
  it('FR-A3: given a missing ID in a milestone in exit, a duplicated ID, or FR-B1 covered only by FR-B10:, when check runs, then it fails and names the ID, and only lists missing IDs of a milestone not in exit', async () => {
    const testFile = (name: string) => `${HEADER}\nit('${name}', () => {})\n`

    // A milestone in exit with a missing ID fails and names it.
    const missing = await runCriteriaCheck(
      repository(plan([{ name: 'M1', status: 'in exit', ids: ['FR-A1', 'FR-A2'] }]), {
        'packages/core/test/a.test.ts': testFile('FR-A1: given, when, then'),
      }),
    )
    expect(missing.exitCode).toBe(1)
    expect(missing.err.join('\n')).toContain('FR-A2')
    expect(missing.err.join('\n')).not.toContain('FR-A1')
    rmSync(root, { recursive: true, force: true })

    // FR-B10: never covers FR-B1.
    const prefix = await runCriteriaCheck(
      repository(plan([{ name: 'M1', status: 'done', ids: ['FR-B1', 'FR-B10'] }]), {
        'packages/core/test/b.test.ts': testFile('FR-B10: given, when, then'),
      }),
    )
    expect(prefix.exitCode).toBe(1)
    expect(prefix.err.join('\n')).toMatch(/\bFR-B1\b(?!0)/)
    rmSync(root, { recursive: true, force: true })

    // A duplicated ID fails and names it, whatever the status.
    const duplicate = await runCriteriaCheck(
      repository(
        plan([
          { name: 'M1', status: 'in progress', ids: ['FR-C1'] },
          { name: 'M2', status: 'proposed', ids: ['FR-C1'] },
        ]),
        { 'scripts/test/c.test.ts': testFile('FR-C1: given, when, then') },
      ),
    )
    expect(duplicate.exitCode).toBe(1)
    expect(duplicate.err.join('\n')).toContain('FR-C1')
    rmSync(root, { recursive: true, force: true })

    // A milestone in progress only lists its missing IDs.
    const listed = await runCriteriaCheck(
      repository(plan([{ name: 'M1', status: 'in progress', ids: ['FR-D1', 'FR-D2'] }]), {
        'examples/basic/d.test.ts': testFile('FR-D1: given, when, then'),
      }),
    )
    expect(listed.exitCode).toBe(0)
    expect(listed.err).toEqual([])
    expect(listed.out.join('\n')).toContain('FR-D2')
    expect(listed.out.join('\n')).toContain('M1')
  })
})

describe('parseMilestones', () => {
  it('reads the status and the first-column IDs of the Criteria table from M1 onward', () => {
    const text = plan([
      { name: 'M1', status: 'in progress', ids: ['FR-A1', 'FR-B1'] },
      { name: 'M2', status: 'in exit', ids: ['FR-E1'] },
      { name: 'M3', ids: ['FR-F1'] },
    ])
    expect(parseMilestones(text)).toEqual([
      { name: 'M1', status: 'in progress', ids: ['FR-A1', 'FR-B1'] },
      { name: 'M2', status: 'in exit', ids: ['FR-E1'] },
      { name: 'M3', status: null, ids: ['FR-F1'] },
    ])
  })

  it('ignores M0, non-functional requirements and tables outside a Criteria section', () => {
    const ids = parseMilestones(plan([{ name: 'M1', status: 'done', ids: ['FR-A1'] }])).flatMap(
      (milestone) => milestone.ids,
    )
    expect(ids).toEqual(['FR-A1'])
  })

  it('reads the real plan: M1 has a recognised status and lists FR-A3', async () => {
    const { readFile } = await import('node:fs/promises')
    const milestones = parseMilestones(await readFile('docs/context/plan.md', 'utf8'))
    const m1 = milestones.find((milestone) => milestone.name === 'M1')
    expect(['proposed', 'in progress', 'in exit', 'done']).toContain(m1?.status)
    expect(m1?.ids).toContain('FR-A3')
    expect(milestones.some((milestone) => milestone.name === 'M0')).toBe(false)
  })
})

describe('maskSource', () => {
  it('blanks comments and string contents, keeping offsets and newlines', () => {
    const source = "a // it('x')\nb /* it('y') */ c 'd' \"e\" `f`"
    const masked = maskSource(source)
    expect(masked.length).toBe(source.length)
    expect(masked).toBe('a           \nb               c \' \' " " ` `')
  })

  it('keeps code inside template substitutions and survives quotes in regular expressions', () => {
    expect(maskSource(`\`a${OPEN}b}c\``)).toBe(`\` ${OPEN}b} \``)
    expect(maskSource("x = /'/; it('y')")).toBe("x = / /; it(' ')")
  })

  it('does not treat a division as a regular expression', () => {
    expect(maskSource("a / b; it('y') / 2")).toBe("a / b; it(' ') / 2")
  })
})

describe('collectTestNames', () => {
  it('reads the first string literal of test, it and describe calls', () => {
    const source = [
      "describe('FR-1: suite', () => {",
      '  it("FR-2: double", () => {})',
      '  test(`FR-3: template`, () => {})',
      "  it.only('FR-4: only', () => {})",
      "  test.concurrent( 'FR-5: spaced' , () => {})",
      '})',
    ].join('\n')
    expect(collectTestNames(source)).toEqual([
      'FR-1: suite',
      'FR-2: double',
      'FR-3: template',
      'FR-4: only',
      'FR-5: spaced',
    ])
  })

  it('ignores skipped, todo and each tests, dynamic templates and lookalike calls', () => {
    const source = [
      "it.skip('FR-1: skipped', () => {})",
      "test.todo('FR-2: todo')",
      "test.each([1])('FR-3: each %s', () => {})",
      `it(\`FR-4: ${OPEN}name}\`, () => {})`,
      "submit('FR-5: not a test')",
      "obj.it('FR-6: a method')",
      'it(name, () => {})',
    ].join('\n')
    expect(collectTestNames(source)).toEqual([])
  })

  it('ignores calls inside comments and strings', () => {
    const source = [
      "// it('FR-1: line comment')",
      "/* test('FR-2: block comment') */",
      'const s = "it(\'FR-3: in a string\')"',
      "it('FR-4: real', () => {})",
    ].join('\n')
    expect(collectTestNames(source)).toEqual(['FR-4: real'])
  })
})

describe('checkCriteria', () => {
  const milestones = [
    { name: 'M1', status: 'in progress', ids: ['FR-A1', 'FR-A2'] },
    { name: 'M2', status: 'done', ids: ['FR-B1', 'FR-B10'] },
  ]

  it('counts an ID as covered only by a name starting with `<ID>:`', () => {
    const report = checkCriteria(milestones, ['FR-A1: x', 'FR-A2 without colon', 'FR-B10: y'])
    expect(report.milestones).toEqual([
      { name: 'M1', status: 'in progress', enforced: false, total: 2, missing: ['FR-A2'] },
      { name: 'M2', status: 'done', enforced: true, total: 2, missing: ['FR-B1'] },
    ])
    expect(report.violations).toEqual(['M2 (done): FR-B1 has no test named "FR-B1: …"'])
  })

  it('fails on an ID that appears in two milestones', () => {
    const report = checkCriteria(
      [
        { name: 'M1', status: 'in progress', ids: ['FR-A1'] },
        { name: 'M2', status: null, ids: ['FR-A1'] },
      ],
      ['FR-A1: x'],
    )
    expect(report.violations).toEqual(['FR-A1 appears in more than one milestone: M1, M2'])
  })

  it('fails on an ID repeated within one milestone', () => {
    const report = checkCriteria(
      [{ name: 'M1', status: 'in progress', ids: ['FR-A1', 'FR-A1'] }],
      [],
    )
    expect(report.violations).toEqual(['FR-A1 appears more than once in M1'])
  })

  it('does not enforce a milestone without a status line', () => {
    const report = checkCriteria([{ name: 'M3', status: null, ids: ['FR-Z1'] }], [])
    expect(report.violations).toEqual([])
    expect(report.milestones[0]?.missing).toEqual(['FR-Z1'])
  })
  it('fails on a test name whose criterion-shaped prefix names no known ID, whatever the status', () => {
    for (const status of ['in progress', 'done', null]) {
      const report = checkCriteria(
        [{ name: 'M1', status, ids: ['FR-A1'] }],
        ['FR-A1: known', 'FR-Z9: unknown', 'NFR-1: not a criterion', 'FR-1: known from M0'],
        ['FR-1'],
      )
      expect(report.violations).toEqual([
        'test "FR-Z9: unknown" names FR-Z9, which no Criteria table lists',
        'test "NFR-1: not a criterion" names NFR-1, which no Criteria table lists',
      ])
    }
  })

  it('ignores names without a criterion-shaped prefix', () => {
    const report = checkCriteria(
      [{ name: 'M1', status: 'done', ids: ['FR-A1'] }],
      ['FR-A1: known', 'reads a file', 'FR-A2 without colon', 'Fr-A2: lowercase', 'FR: no number'],
    )
    expect(report.violations).toEqual([])
  })
})

describe('runCriteriaCheck', () => {
  it('fails on a test named after an unknown criterion and accepts IDs of M0', async () => {
    const result = await runCriteriaCheck(
      repository(plan([{ name: 'M1', status: 'in progress', ids: ['FR-A1'] }]), {
        'scripts/test/a.test.ts': `${HEADER}\nit('FR-1: from M0', () => {})\n`,
        'packages/core/test/b.test.ts': `${HEADER}\nit('FR-A9: unknown', () => {})\n`,
      }),
    )
    expect(result.exitCode).toBe(1)
    expect(result.err).toEqual([
      'criteria: test "FR-A9: unknown" names FR-A9, which no Criteria table lists',
    ])
  })

  it('scans only test files under packages/*/test, examples and scripts/test', async () => {
    const result = await runCriteriaCheck(
      repository(plan([{ name: 'M1', status: 'in exit', ids: ['FR-A1', 'FR-A2', 'FR-A3'] }]), {
        'packages/core/test/deep/a.test.ts': `${HEADER}\nit('FR-A1: a', () => {})\n`,
        'packages/core/src/a.test.ts': `${HEADER}\nit('FR-A2: in src', () => {})\n`,
        'packages/core/test/a.ts': `${HEADER}\nit('FR-A2: not a test file', () => {})\n`,
        'examples/node_modules/x/a.test.ts': `${HEADER}\nit('FR-A2: dependency', () => {})\n`,
        'scripts/test/c.test.ts': `${HEADER}\nit('FR-A3: c', () => {})\n`,
      }),
    )
    expect(result.exitCode).toBe(1)
    expect(result.err).toEqual(['criteria: M1 (in exit): FR-A2 has no test named "FR-A2: …"'])
    expect(result.out).toContain('criteria: M1 (in exit): 2/3 covered')
  })
})

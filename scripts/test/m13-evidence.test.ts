// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The evidence of M13 (plan.md) that no package test carries:
// - FR-CTX0: every test file of the suite at `5fedb32` is unchanged, or changed only as the
//   specification allows (FR-GD1 amended, the package and entry-point counts and the size targets
//   ADR 0016 §13 lists) or by tests added after the existing ones. The fixture holds each file's
//   SHA-256 at `5fedb32`, and the lines at `5fedb32` of each file that changed since, captured
//   with `git show`.
// - FR-CTX27: every new export of core, context, tools and otel is used by a usage test or
//   excluded with a reason, the context guide is in place among 15 guides, and the glossary has
//   the rows ADR 0016's consequences list.
// - FR-CTX28: the red-evidence record names, for every capability, a first test that exists and
//   carries its criterion, and an API element that `5fedb32` lacked and the snapshot now has; the
//   cache hints alone change no API, as the record says.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveReference } from '../lib/layout.ts'
import { checkUsage } from '../lib/usage.ts'

const root = join(import.meta.dirname, '../..')
const read = (path: string) => readFileSync(join(root, resolveReference(path)), 'utf8')
const lineHash = (line: string) => createHash('sha256').update(line).digest('hex').slice(0, 16)

/** The reason of the M17 amendments (ADR 0019 §6). */
const M17 =
  'the layout of ADR 0019: identities resolved under the language roots (decisions, 7 Dec, "M17 evidence amendments")'

/** The reason of the M16 amendments of `lugos-602` (ADR 0020; plan.md, FR-FU16). */
const M16 =
  'the frozen references of lugos-602 name the layout of ADR 0019 (M16 T10; decisions, 7 Dec, "M16 evidence amendments")'

/** The reason of the M20 T2 amendments (ADR 0025 §10; FR-MED22). */
const M20_T2_TESTS =
  'M20 T2 (lugos-8b2.2): a user part may be an image or a file part; the core media tests join existing acceptance files, since a new one would break the 26 files of FR-LANG5 (decisions, 10 Dec, "Maintainer: M20 approved" and "(agent) M20 T2 (`lugos-8b2.2`)")'
/** The reason of the M20 T4 amendments (ADR 0025 §5 and §11; FR-MED22). */
const M20_T4 =
  'M20 T4 (lugos-8b2.4): `RunCase.input` is a `RunInput` (ADR 0025 §5), so the test types its case input as one, no assertion changed (decisions, 10 Dec, "Maintainer: M20 approved" and "(agent) M20 T4 (`lugos-8b2.4`)")'
/** The reason of the ag-ui usage test's amendment, which only M20 T2 may make, under this row. */
const M20_AG_UI =
  'a user part may be an image or a file part, so the test reads text parts only (M20 T2; decisions, 10 Dec, "Maintainer: M20 core size, the ag-ui usage test and T11 (`lugos-5jr`)")'

/** Files whose change only adds lines: the lines at `5fedb32` must still be there, in order. */
const ADDED_ONLY: Record<string, string> = {
  'examples/no-side-effects.test.ts': 'imports @lugos/context with the other packages',
  'scripts/test/deps.test.ts': 'FR-CTX26 added',
}
/** Files whose existing assertions changed, each for a reason FR-CTX0 or ADR 0016 §13 gives. */
const AMENDED: Record<string, string> = {
  'packages/evals/test/acceptance/cases-from-runs.test.ts': M20_T4,
  'packages/evals/test/acceptance/judges.test.ts': M20_T4,
  'packages/core/test/acceptance/conversation.test.ts': `an exchange input is a RunInput, read as a string; and FR-MED10 added; ${M20_T2_TESTS}`,
  'packages/core/test/acceptance/text-run.test.ts': `FR-MED1 added, with its imports; ${M20_T2_TESTS}`,
  'packages/core/test/acceptance/answers-and-tool-errors.test.ts': `FR-MED9 added, with its imports; ${M20_T2_TESTS}`,
  'packages/core/test/acceptance/interrupt-resume.test.ts': `FR-MED14 added, with its imports; ${M20_T2_TESTS}`,
  'packages/ag-ui/test/usage/decide-in-start-who-runs-what.test.ts': M20_AG_UI,
  'packages/provider-http/test/conformance/responses-live-replay.test.ts':
    'the live-m7 replays report cacheWriteInputTokens 0 (decisions, 9 Dec, "Maintainer: lugos-t72 reference window", `lugos-29d`)',
  'examples/guides.test.ts': `FR-GD1, amended to 15 guides (decisions, 3 Dec, "M13 T5"), then 16 (decisions, 3 Dec, "M14 T2"); and ${M17}`,
  'scripts/test/m12-evidence.test.ts': `the guide count of FR-RES30 follows the package count, 15 (decisions, 3 Dec, "M13 T5"); and ${M16}; and ${M17}`,
  'scripts/test/size.test.ts': `the context target (ADR 0016 §1) and the tools target 600 (ADR 0016, amendment of 2026-12-03); and the core target 2,420 of ADR 0025 §11, as amended on 10 Dec (${M20_T2_TESTS}); and the provider-http target 1,750 of ADR 0025 §11 (M20 T3, lugos-8b2.3; decisions, 10 Dec, "Maintainer: M20 approved"); and the otel target 700 of ADR 0025 §11 (M20 T4, lugos-8b2.4; decisions, 10 Dec, "Maintainer: M20 approved")`,
  'scripts/test/licences.test.ts': 'package count 14 to 15 (ADR 0016 §13)',
  'scripts/test/pack.test.ts': `package count 14 to 15 (ADR 0016 §13); and ${M17}`,
  'scripts/test/pack/smoke.test.ts': `package list and count 14 to 15 (ADR 0016 §13); and ${M17}`,
  'scripts/test/release-config.test.ts': `package count 14 to 15 (ADR 0016 §13); and ${M17}`,
  'scripts/test/release-version.test.ts': `package count 14 to 15 (ADR 0016 §13); and ${M17}`,
  'scripts/test/usage-docs.test.ts': `package count 14 to 15 (ADR 0016 §13); and ${M17}`,
  'scripts/test/aliases.test.ts': 'entry-point count 16 to 17 (ADR 0016 §13)',
  'scripts/test/m11-evidence.test.ts': M17,
  'scripts/test/reachability.test.ts': M17,
  'scripts/test/sbom.test.ts': M17,
  'examples/readme-blocks.test.ts': M17,
  'packages/a2ui/test/usage/describe-properties-with-the-schema-subset.test.ts': M16,
  'packages/a2ui/test/usage/send-only-valid-surfaces-to-the-client.test.ts': M16,
  'packages/elysia/test/usage/recover-a-durable-run.test.ts': M16,
  'packages/elysia/test/usage/wrap-the-approval-desk.test.ts': M16,
}

type SuiteFixture = {
  commit: string
  files: Record<string, { sha256: string; lines?: readonly string[] }>
}

/** Whether `old` appears in `current` in order, other lines allowed in between. */
function isSubsequence(old: readonly string[], current: readonly string[]): boolean {
  let at = 0
  for (const line of current) if (at < old.length && line === old[at]) at++
  return at === old.length
}

/** The glossary's rows, by their bold term. */
function glossaryRows(): Map<string, string> {
  const rows = new Map<string, string>()
  for (const line of read('docs/context/glossary.md').split('\n')) {
    const match = line.match(/^\| \*\*(.+?)\*\* \|/)
    if (match?.[1]) rows.set(match[1], line)
  }
  return rows
}

describe('M13 evidence', () => {
  it('FR-CTX0: given the suite at 5fedb32, when it runs after M13, then every test file is unchanged, except FR-GD1, the package-count and entry-point-count tests and the size targets ADR 0016 §13 lists, and the files that only gained tests', () => {
    const fixture: SuiteFixture = JSON.parse(read('scripts/test/fixtures/m13-suite-5fedb32.json'))
    expect(fixture.commit).toBe('5fedb32')
    expect(Object.keys(fixture.files).length).toBeGreaterThan(250)

    const changed: string[] = []
    const problems: string[] = []
    for (const [path, { sha256, lines }] of Object.entries(fixture.files)) {
      if (!existsSync(join(root, resolveReference(path)))) {
        problems.push(`${path}: removed`)
        continue
      }
      const text = read(path)
      if (createHash('sha256').update(text).digest('hex') === sha256) continue
      changed.push(path)
      if (path in AMENDED) continue
      if (!(path in ADDED_ONLY)) problems.push(`${path}: changed, and FR-CTX0 allows no reason`)
      else if (!lines || !isSubsequence(lines, text.split('\n').map(lineHash))) {
        problems.push(`${path}: a line of 5fedb32 was changed or removed`)
      }
    }
    expect(problems).toEqual([])
    expect(changed.sort()).toEqual([...Object.keys(ADDED_ONLY), ...Object.keys(AMENDED)].sort())
  })

  it('FR-CTX27: given every new export of core, context, tools and otel, docs/guides/ and the glossary, when check-usage, the guides test and a glossary check run, then every export is used by a usage test or excluded with a reason, docs/guides/context.md has the five sections and is linked from the context README among 15 guides, and the glossary has the rows of ADR 0016, request_invalid and tool_not_offered included', () => {
    const NEW_EXPORTS: Record<string, Record<string, readonly string[]>> = {
      '@lugos/core': { '.': ['PrepareContext', 'PreparedRequest'] },
      '@lugos/context': {
        '.': [
          'CompactionMemo',
          'CompactionOptions',
          'Redact',
          'RedactWhere',
          'ToolSelectionOptions',
          'compaction',
          'redaction',
          'redactMessages',
          'toolSelection',
        ],
      },
      '@lugos/tools': { '.': ['AgentToolOptions', 'agentTool', 'todoTool'] },
      '@lugos/otel': { '.': ['Redact', 'RedactWhere'] },
    }
    const coverage = checkUsage(root).coverage
    const four = Object.keys(NEW_EXPORTS)
    for (const row of coverage.filter((entry) => four.includes(entry.package))) {
      expect(row.missing, `${row.package} ${row.entry}`).toEqual([])
      const covered = [...row.used, ...row.excluded.map((excluded) => excluded.name)]
      for (const name of NEW_EXPORTS[row.package]?.[row.entry] ?? []) {
        expect(covered, `${row.package} ${row.entry}`).toContain(name)
      }
    }
    for (const [name, entries] of Object.entries(NEW_EXPORTS)) {
      for (const entry of Object.keys(entries)) {
        expect(coverage.some((row) => row.package === name && row.entry === entry)).toBe(true)
      }
    }

    const guide = read('docs/guides/context.md')
    expect([...guide.matchAll(/^## (.+)$/gm)].map((match) => match[1]?.trim())).toEqual([
      'The problem',
      'A complete program',
      'The steps',
      'Failure cases',
      'Next guide',
    ])
    expect(read('packages/context/README.md')).toContain(
      '](https://github.com/belenos-org/lugos/blob/main/docs/guides/context.md)',
    )
    // The guide count follows the package count: 16 since M14 T2 (ADR 0017 §11; decisions, 3 Dec,
    // "M14 T2"), 17 since M24 T1 (decisions, 12 Dec, "Maintainer: M24 approved").
    expect(read('examples/guides.test.ts')).toContain('expect(packages).toHaveLength(17)')

    const rows = glossaryRows()
    const TERMS = [
      'Request hook',
      'Prepared request',
      'Offered tools',
      'Usage report',
      'Compaction',
      'Summary',
      'Memo',
      'Tool selection',
      'Redaction',
      'Todo list',
      'Subagent',
      'Cache hint',
      '`request_invalid`',
    ]
    expect(TERMS.filter((term) => !rows.has(term))).toEqual([])
    expect(rows.get('Hook')).toContain('`prepareModel`')
    expect(rows.get('Tool error')).toContain('`tool_not_offered`')
  })

  it('FR-CTX28: given the red-evidence record of M13, when it is read, then each capability of FR-CTX28 has a row whose first test exists and carries its criterion, and whose API element missing at 5fedb32 is now in its snapshot, the cache hints excepted as a new passing test', () => {
    const CAPABILITIES = [
      'FR-CTX1',
      'FR-CTX4',
      'FR-CTX5',
      'FR-CTX8',
      'FR-CTX9',
      'FR-CTX30',
      'FR-CTX29',
      'FR-CTX12',
      'FR-CTX32',
      'FR-CTX15',
      'FR-CTX16',
      'FR-CTX17',
      'FR-CTX19',
      'FR-CTX21',
      'FR-CTX22',
      'FR-CTX25',
    ]
    const rows = read('docs/context/usage/m13-red-evidence.md')
      .split('\n')
      .map((line) =>
        line.match(
          /^\| [^|]+ \| (FR-CTX\d+) \| `([^`]+)` \| (?:`(api\/[^`]+)`|none) \| (?:`([^`]+)`|(none)[^|]*) \| ([^|]+) \|$/,
        ),
      )
      .flatMap((match) =>
        match
          ? [
              {
                id: match[1] ?? '',
                file: match[2] ?? '',
                api: match[3],
                missing: match[4],
                failing: match[6] ?? '',
              },
            ]
          : [],
      )

    expect(rows.map((row) => row.id).sort()).toEqual([...CAPABILITIES].sort())
    for (const { id, file, api, missing, failing } of rows) {
      expect(existsSync(join(root, resolveReference(file))), file).toBe(true)
      expect(read(file), file).toMatch(new RegExp(`['"\`]${id}: given`))
      if (id === 'FR-CTX25') {
        // FR-CTX28: the cache-hint test documents existing behaviour; it is new and passes.
        expect([api, missing]).toEqual([undefined, undefined])
        expect(failing).toContain('passes')
        continue
      }
      expect(api, id).toBeDefined()
      expect(read(api ?? ''), `${api}: ${missing}`).toContain(missing ?? '\u0000')
    }
  })
})

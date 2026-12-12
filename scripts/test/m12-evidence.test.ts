// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The evidence of M12 (plan.md) that no package test carries:
// - FR-RES0: every test file of the suite at `5769429` is unchanged, or changed only as the
//   specification allows (an amended row, a package count, the size targets, ADR 0015 §4) or by
//   tests added after the existing ones. The fixture holds each file's SHA-256 at `5769429`, and
//   the lines at `5769429` of each file that changed since, captured with `git show`.
// - FR-RES30: every new export of the six packages M12 changed is used by a usage test or
//   excluded with a reason, and the models guide is in place among 14 guides.
// - FR-RES31: the red-evidence record names, for every capability, a first test that exists and
//   carries its criterion, and an API element that `5769429` lacked and the snapshot now has.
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

/** Files whose change only adds lines: the lines at `5769429` must still be there, in order. */
const ADDED_ONLY: Record<string, string> = {
  'examples/no-side-effects.test.ts': 'imports @lugos/models with the other packages',
  'packages/otel/test/acceptance/conventions.test.ts':
    'FR-RES27: rows 82 and 83 are set, so FR-OT1 traces with a prompt and checks the values',
  'packages/provider-http/test/acceptance/chat.test.ts': 'FR-RES3 added',
  'scripts/test/deps.test.ts': 'FR-RES29 added',
}
/** Files whose existing assertions changed, each for a reason FR-RES0 or ADR 0015 gives. */
const AMENDED: Record<string, string> = {
  'packages/evals/test/acceptance/cases-from-runs.test.ts': M20_T4,
  'packages/evals/test/acceptance/judges.test.ts': M20_T4,
  'packages/core/test/acceptance/conversation.test.ts': `an exchange input is a RunInput, read as a string; and FR-MED10 added; ${M20_T2_TESTS}`,
  'packages/core/test/acceptance/text-run.test.ts': `FR-MED1 added, with its imports; ${M20_T2_TESTS}`,
  'packages/core/test/acceptance/answers-and-tool-errors.test.ts': `FR-MED9 added, with its imports; ${M20_T2_TESTS}`,
  'packages/core/test/acceptance/interrupt-resume.test.ts': `FR-MED14 added, with its imports; ${M20_T2_TESTS}`,
  'packages/ag-ui/test/usage/decide-in-start-who-runs-what.test.ts': M20_AG_UI,
  'examples/guides.test.ts': `FR-GD1, amended to 14 guides; and ${M17}`,
  'packages/provider-http/test/acceptance/messages.test.ts': 'FR-MSG6, amended; FR-RES5 added',
  'packages/provider-http/test/acceptance/responses.test.ts':
    'FR-OR5, amended; the two-count usage of FR-OR6, FR-OR7 and FR-OR9 (ADR 0015 §4); FR-RES4 added',
  'packages/provider-http/test/conformance/responses-live-replay.test.ts':
    'the two-count usage of the recorded session (ADR 0015 §4)',
  'scripts/test/size.test.ts': `the size targets (ADR 0015 §11); and the core target 2,420 of ADR 0025 §11, as amended on 10 Dec (${M20_T2_TESTS}); and the provider-http target 1,750 of ADR 0025 §11 (M20 T3, lugos-8b2.3; decisions, 10 Dec, "Maintainer: M20 approved"); and the otel target 700 of ADR 0025 §11 (M20 T4, lugos-8b2.4; decisions, 10 Dec, "Maintainer: M20 approved")`,
  'scripts/test/licences.test.ts': 'package count 13 to 14 (ADR 0015 §11)',
  'scripts/test/pack.test.ts': `package count 13 to 14 (ADR 0015 §11); and ${M17}`,
  'scripts/test/pack/smoke.test.ts': `package count 13 to 14 (ADR 0015 §11); and ${M17}`,
  'scripts/test/release-config.test.ts': `package count 13 to 14 (ADR 0015 §11); and ${M17}`,
  'scripts/test/release-version.test.ts': `package count 13 to 14 (ADR 0015 §11); and ${M17}`,
  'scripts/test/usage-docs.test.ts': `package count 13 to 14 (ADR 0015 §11); and ${M17}`,
  'scripts/test/aliases.test.ts':
    'entry-point count 15 to 16, the package count of ADR 0015 §11 (decisions, M12 T5)',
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

describe('M12 evidence', () => {
  it('FR-RES0: given the suite at 5769429, when it runs after M12, then every test file is unchanged, except the amended rows, the package counts, the size targets and the usage shapes ADR 0015 lists, and the files that only gained tests', () => {
    const fixture: SuiteFixture = JSON.parse(read('scripts/test/fixtures/m12-suite-5769429.json'))
    expect(fixture.commit).toBe('5769429')
    expect(Object.keys(fixture.files).length).toBeGreaterThan(200)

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
      if (!(path in ADDED_ONLY)) problems.push(`${path}: changed, and FR-RES0 allows no reason`)
      else if (!lines || !isSubsequence(lines, text.split('\n').map(lineHash))) {
        problems.push(`${path}: a line of 5769429 was changed or removed`)
      }
    }
    expect(problems).toEqual([])
    expect(changed.sort()).toEqual([...Object.keys(ADDED_ONLY), ...Object.keys(AMENDED)].sort())
  })

  it('FR-RES30: given every new export of core, models, tools, testing, provider-http and otel, and docs/guides/, when check-usage and the guides test run, then every export is used by a usage test or excluded with a reason, and docs/guides/models.md has the five sections, is linked from the models README, and is one of 14 guides', () => {
    const NEW_EXPORTS: Record<string, Record<string, readonly string[]>> = {
      '@lugos/core': { '.': ['addUsage'] },
      '@lugos/models': {
        '.': [
          'CachedModelOptions',
          'CachedPromptSourceOptions',
          'FallbackOptions',
          'ModelCache',
          'Prompt',
          'PromptRef',
          'PromptSource',
          'RateLimiter',
          'cachedModel',
          'cachedPromptSource',
          'fallbackModel',
          'rateLimited',
          'routedModel',
        ],
      },
      '@lugos/tools': { '.': ['RetryPolicy', 'retrying'] },
      '@lugos/testing': {
        '.': ['PromptEntry', 'PromptSourceShape', 'memoryPromptSource'],
        './contracts': ['PromptEntry', 'PromptSourceShape', 'promptSourceContract'],
      },
    }
    const coverage = checkUsage(root).coverage
    const six = ['core', 'models', 'tools', 'testing', 'provider-http', 'otel'].map(
      (name) => `@lugos/${name}`,
    )
    for (const row of coverage.filter((entry) => six.includes(entry.package))) {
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

    const guide = read('docs/guides/models.md')
    expect([...guide.matchAll(/^## (.+)$/gm)].map((match) => match[1]?.trim())).toEqual([
      'The problem',
      'A complete program',
      'The steps',
      'Failure cases',
      'Next guide',
    ])
    expect(read('packages/models/README.md')).toContain(
      '](https://github.com/belenos-org/lugos/blob/main/docs/guides/models.md)',
    )
    // The guide count follows the package count: 15 since M13 T5 (ADR 0016 §13; decisions, 3 Dec,
    // "M13 T5"), 16 since M14 T2 (ADR 0017 §11; decisions, 3 Dec, "M14 T2"),
    // 17 since M24 T1 (decisions, 12 Dec, "Maintainer: M24 approved").
    expect(read('examples/guides.test.ts')).toContain('expect(packages).toHaveLength(17)')
  })

  it('FR-RES31: given the red-evidence record of M12, when it is read, then each capability of FR-RES31 has a row whose first test exists and carries its criterion, and whose API element missing at 5769429 is now in its snapshot', () => {
    const CAPABILITIES = [
      'FR-RES1',
      'FR-RES3',
      'FR-RES4',
      'FR-RES5',
      'FR-RES6',
      'FR-RES7',
      'FR-RES8',
      'FR-RES9',
      'FR-RES10',
      'FR-RES13',
      'FR-RES15',
      'FR-RES16',
      'FR-RES32',
      'FR-RES19',
      'FR-RES21',
      'FR-RES23',
      'FR-RES25',
      'FR-RES27',
      'FR-RES28',
    ]
    const rows = read('docs/context/usage/m12-red-evidence.md')
      .split('\n')
      .map((line) =>
        line.match(/^\| [^|]+ \| (FR-RES\d+) \| `([^`]+)` \| `(api\/[^`]+)` \| `([^`]+)` \|/),
      )
      .flatMap((match) =>
        match
          ? [
              {
                id: match[1] ?? '',
                file: match[2] ?? '',
                api: match[3] ?? '',
                missing: match[4] ?? '',
              },
            ]
          : [],
      )

    expect(rows.map((row) => row.id).sort()).toEqual([...CAPABILITIES].sort())
    for (const { id, file, api, missing } of rows) {
      expect(existsSync(join(root, resolveReference(file))), file).toBe(true)
      expect(read(file), file).toMatch(new RegExp(`['"\`]${id}: given`))
      expect(read(api), `${api}: ${missing}`).toContain(missing)
    }
  })
})

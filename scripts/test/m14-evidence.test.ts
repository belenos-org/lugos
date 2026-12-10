// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The evidence of M14 (plan.md) that no package test carries:
// - FR-GOV0: every test file of the suite at `badfabc` is unchanged, or changed only as the
//   specification allows (FR-GD1 amended, the package and entry-point counts and the size targets
//   ADR 0017 §11 lists) or by tests added after the existing ones. The fixture holds each file's
//   SHA-256 at `badfabc`, and the lines at `badfabc` of each file that changed since, captured
//   with `git show`.
// - FR-GOV1: every file under `packages/core/src` and `api/core.d.ts` is byte for byte what it was
//   at `badfabc`, none added or removed, and the core measures 2,201 non-test lines; amended in M16
//   T1 (decisions, 7 Dec, "M16 evidence amendments"): a core source file may differ only as
//   CORE_AMENDED lists it, the count is CORE_LINES, and `api/core.d.ts` never changes; amended in
//   M20 T1 (decisions, 10 Dec, "Maintainer: M20 approved"; ADR 0025 §10): CORE_AMENDED may list
//   `api/core.d.ts`, and CORE_LINES may move, only under that row.
// - FR-GOV29 (documents): the governance README and guide state that lugos makes no claim of
//   compliance, and use neither "compliant" nor "certified".
// - FR-GOV30: every new export of governance, hitl, testing, otel and mcp is used by a usage test
//   or excluded with a reason, the governance guide is in place among 16 guides, and the glossary
//   has the rows ADR 0017's consequences list.
// - FR-GOV31: the red-evidence record names, for every capability, a first test that exists and
//   carries its criterion, and an API element that the snapshot now has.
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  type Amendment,
  type CoreLines,
  checkAmendedHashes,
  coreAmendmentProblems,
} from '../lib/frozen.ts'
import { resolveReference } from '../lib/layout.ts'
import { measureWorkspace, SIZE_TARGETS } from '../lib/size.ts'
import { checkUsage } from '../lib/usage.ts'

const root = join(import.meta.dirname, '../..')
const read = (path: string) => readFileSync(join(root, resolveReference(path)), 'utf8')
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
const lineHash = (line: string) => sha256(line).slice(0, 16)

/** The reason of the M17 amendments (ADR 0019 §6). */
const M17 =
  'the layout of ADR 0019: identities resolved under the language roots (decisions, 7 Dec, "M17 evidence amendments")'

/** The reason of the M16 amendments of `lugos-602` (ADR 0020; plan.md, FR-FU16). */
const M16 =
  'the frozen references of lugos-602 name the layout of ADR 0019 (M16 T10; decisions, 7 Dec, "M16 evidence amendments")'

/** Files whose change only adds lines: the lines at `badfabc` must still be there, in order. */
const ADDED_ONLY: Record<string, string> = {
  'examples/no-side-effects.test.ts':
    'imports @lugos/governance with the other packages (ADR 0017 §11; decisions, 3 Dec, "M14 T2")',
  'scripts/test/deps.test.ts': 'FR-GOV8 added (decisions, 3 Dec, "M14 T2")',
}
/** Files whose existing assertions changed, each for a reason FR-GOV0 or ADR 0017 §11 gives. */
const AMENDED: Record<string, string> = {
  'packages/provider-http/test/conformance/responses-live-replay.test.ts':
    'the live-m7 replays report cacheWriteInputTokens 0 (decisions, 9 Dec, "Maintainer: lugos-t72 reference window", `lugos-29d`)',
  'examples/guides.test.ts': `FR-GD1, amended to 16 guides in T2 (ADR 0017 §11; decisions, 3 Dec, "M14 T2"); and ${M17}`,
  'scripts/test/m12-evidence.test.ts': `the guide count of FR-RES30 follows the package count, 16 (decisions, 3 Dec, "M14 T2"); and ${M16}; and ${M17}`,
  'scripts/test/m13-evidence.test.ts': `the guide count of FR-CTX27 follows the package count, 16, and FR-CTX0 records it (decisions, 3 Dec, "M14 T2"); and ${M16}; and ${M17}`,
  'scripts/test/size.test.ts':
    'the governance target and the raised testing, hitl and otel targets (ADR 0017 §14 and its amendment)',
  'scripts/test/licences.test.ts': 'package count 15 to 16 (ADR 0017 §11)',
  'scripts/test/pack.test.ts': `package list and count 15 to 16 (ADR 0017 §11); and ${M17}`,
  'scripts/test/pack/smoke.test.ts': `package count 15 to 16 (ADR 0017 §11); and ${M17}`,
  'scripts/test/release-config.test.ts': `package count 15 to 16 (ADR 0017 §11); and ${M17}`,
  'scripts/test/release-version.test.ts': `package count 15 to 16 (ADR 0017 §11); and ${M17}`,
  'scripts/test/usage-docs.test.ts': `package count 15 to 16 (ADR 0017 §11); and ${M17}`,
  'scripts/test/aliases.test.ts': 'entry-point count 17 to 18 (ADR 0017 §11)',
  'scripts/test/m11-evidence.test.ts': M17,
  'scripts/test/reachability.test.ts': M17,
  'scripts/test/sbom.test.ts': M17,
  'examples/readme-blocks.test.ts': M17,
  'packages/a2ui/test/usage/describe-properties-with-the-schema-subset.test.ts': M16,
  'packages/a2ui/test/usage/send-only-valid-surfaces-to-the-client.test.ts': M16,
  'packages/elysia/test/usage/recover-a-durable-run.test.ts': M16,
  'packages/elysia/test/usage/wrap-the-approval-desk.test.ts': M16,
}

/**
 * FR-GOV1's amendment table (M16 T1; ADR 0020 §1; decisions, 7 Dec, "M16 evidence amendments"):
 * each core source file that may differ from `badfabc`, with its SHA-256 after the change and the
 * decision that allows it. `api/core.d.ts` is listed only under the maintainer's row approving
 * M20 (M20 T1; ADR 0025 §10).
 */
const CORE_AMENDED: Readonly<Record<string, Amendment>> = {
  'packages/core/src/domain/transition.ts': {
    sha256: '98116ad09afe9bad8dd7e94e3ed1d53ccedc5061266aede4ac039b230e23b663',
    decision:
      'M16 T2, FR-FU4 (ADR 0020 §3): a failed save reports its held usage; then FR-FU3 (ADR 0020 §2), applied at the pin move (T12): tool-phase requests in call order; decisions, 7 Dec, "(agent) M16 T2 stop resolved"; then the J-1 correction (N-6, N-7): no empty id, comments; decisions, 7 Dec, "(agent) M16 J-1 correction"',
  },
  'packages/core/src/runtime/loop.ts': {
    sha256: 'f22a62eab21d1533258601b9672e69ad3b905236f08e2e0a624621da570669ed',
    decision:
      'M16 J-1 correction, FR-FU3 (ADR 0020 §2): the pump hands settled tool calls to the core in the order they settled; decisions, 7 Dec, "(agent) M16 J-1 correction"',
  },
}
/** The core's exact non-test line count: 2,201 at `badfabc`, then after each listed change. */
const CORE_LINES: CoreLines = {
  lines: 2229,
  decision: 'the M16 changes CORE_AMENDED lists (decisions, 7 Dec, "(agent) M16 J-1 correction")',
}
/** The count before M20; it moves only under the row that amends FR-GOV1 for M20 (ADR 0025 §10). */
const CORE_LINES_BEFORE_M20 = 2229
const M20_ROW = 'Maintainer: M20 approved'

type SuiteFixture = {
  commit: string
  files: Record<string, { sha256: string; lines?: readonly string[] }>
  core: Record<string, string>
}
const fixture: SuiteFixture = JSON.parse(read('scripts/test/fixtures/m14-suite-badfabc.json'))

/** Whether `old` appears in `current` in order, other lines allowed in between. */
function isSubsequence(old: readonly string[], current: readonly string[]): boolean {
  let at = 0
  for (const line of current) if (at < old.length && line === old[at]) at++
  return at === old.length
}

/** Every file under the identity `directory`, as identities (ADR 0019 §2). */
function filesUnder(directory: string): string[] {
  const base = join(root, resolveReference(directory))
  return readdirSync(base, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => `${directory}${join(entry.parentPath, entry.name).slice(base.length)}`)
    .sort()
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

describe('M14 evidence', () => {
  it('FR-GOV0: given the suite at badfabc, when it runs after M14, then every test file is unchanged, except FR-GD1, the package-count and entry-point-count tests and the size targets ADR 0017 §11 lists, and the files that only gained tests', () => {
    expect(fixture.commit).toBe('badfabc')
    expect(Object.keys(fixture.files).length).toBeGreaterThan(300)

    const changed: string[] = []
    const problems: string[] = []
    for (const [path, { sha256: hash, lines }] of Object.entries(fixture.files)) {
      if (!existsSync(join(root, resolveReference(path)))) {
        problems.push(`${path}: removed`)
        continue
      }
      const text = read(path)
      if (sha256(text) === hash) continue
      changed.push(path)
      if (path in AMENDED) continue
      if (!(path in ADDED_ONLY)) problems.push(`${path}: changed, and FR-GOV0 allows no reason`)
      else if (!lines || !isSubsequence(lines, text.split('\n').map(lineHash))) {
        problems.push(`${path}: a line of badfabc was changed or removed`)
      }
    }
    expect(problems).toEqual([])
    expect(changed.sort()).toEqual([...Object.keys(ADDED_ONLY), ...Object.keys(AMENDED)].sort())
  })

  it('FR-GOV1: given a fixture of the SHA-256 of every file under packages/core/src and of api/core.d.ts at badfabc, when the evidence test runs, then every hash is unchanged, no file was added or removed, and the size report gives the core 2,201 lines', async () => {
    const paths = Object.keys(fixture.core)
    expect(paths).toContain('api/core.d.ts')
    expect(paths.length).toBeGreaterThan(20)
    // The amendment table moves the frozen core to the hashes it lists; api/core.d.ts and the
    // line count move only under the maintainer's row approving M20 (ADR 0025 §10).
    expect(coreAmendmentProblems(CORE_AMENDED, CORE_LINES, CORE_LINES_BEFORE_M20, M20_ROW)).toEqual(
      [],
    )
    const current = Object.fromEntries(
      [...filesUnder('packages/core/src'), 'api/core.d.ts'].map((path) => [
        path,
        sha256(read(path)),
      ]),
    )
    expect(checkAmendedHashes(fixture.core, current, CORE_AMENDED)).toEqual([])

    const sizes = await measureWorkspace(root, SIZE_TARGETS)
    expect(sizes.find((size) => size.directory === 'core')?.lines).toBe(CORE_LINES.lines)
  })

  it('FR-GOV29: given the governance README and guide, when the evidence test reads them, then each holds the statement of ADR 0017 §10 that lugos makes no claim of compliance, and neither uses the words "compliant" or "certified"', () => {
    for (const path of ['packages/governance/README.md', 'docs/guides/governance.md']) {
      const text = read(path)
      expect(text, path).toContain('makes no claim of compliance or certification')
      expect(text.toLowerCase(), path).not.toMatch(/\bcompliant\b|\bcertified\b/)
    }
  })

  it('FR-GOV30: given every new export of governance, hitl, testing, otel and mcp, docs/guides/ and the glossary, when check-usage, the guides test and a glossary check run, then every export is used by a usage test or excluded with a reason, docs/guides/governance.md has the five sections and is linked from the governance README among 16 guides, and the glossary has the rows of ADR 0017, audit_failed, store_key_unavailable and store_decrypt_failed included', () => {
    const NEW_EXPORTS: Record<string, Record<string, readonly string[]>> = {
      '@lugos/governance': {
        '.': [
          'ApprovalRecordOf',
          'ApprovalStoreView',
          'ApprovalWriteOf',
          'AuditEntry',
          'AuditOptions',
          'AuditSink',
          'ConversationStoreView',
          'EncryptOptions',
          'Envelope',
          'ForgetStores',
          'Forgotten',
          'KeyRing',
          'Lifecycle',
          'ListPage',
          'ListQuery',
          'ManagedApprovalStore',
          'ManagedConversationStore',
          'ManagedRunStore',
          'PruneQuery',
          'RecordLabels',
          'RunClaimOf',
          'RunRecordOf',
          'RunStoreView',
          'RunWriteOf',
          'Scope',
          'ScopedLifecycle',
          'StoreSummary',
          'StoredRunOf',
          'audited',
          'auditedAgent',
          'auditedDesk',
          'encrypted',
          'forget',
          'scoped',
        ],
      },
      '@lugos/hitl': {
        '.': [
          'ApprovalRecordOf',
          'LabelsShape',
          'LifecycleShape',
          'ListQueryShape',
          'ManagedApprovalStoreShape',
          'ManagedMemoryApprovalStore',
          'ManagedRunStoreShape',
          'PruneQueryShape',
          'RunRecordOf',
          'ScopeShape',
          'StoredRunOf',
          'SummaryShape',
        ],
      },
      '@lugos/testing': {
        '.': [
          'LifecycleShape',
          'ListQueryShape',
          'ManagedConversationStoreShape',
          'PruneQueryShape',
          'ScopeShape',
          'SummaryShape',
        ],
        './contracts': [
          'LifecycleShape',
          'ListQueryShape',
          'ManagedApprovalStoreShape',
          'ManagedConversationStoreShape',
          'ManagedRunStoreShape',
          'PruneQueryShape',
          'ScopeShape',
          'SummaryShape',
          'approvalStoreLifecycleContract',
          'conversationStoreLifecycleContract',
          'opaqueFieldContract',
          'runStoreLifecycleContract',
        ],
      },
      '@lugos/otel': { '.': ['TraceCarrier', 'traceCarrier'] },
      // `meta` is an option of `connectMcp`: no new export, but the entry stays covered.
      '@lugos/mcp': { '.': [] },
    }
    const coverage = checkUsage(root).coverage
    const five = Object.keys(NEW_EXPORTS)
    for (const row of coverage.filter((entry) => five.includes(entry.package))) {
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

    const guide = read('docs/guides/governance.md')
    expect([...guide.matchAll(/^## (.+)$/gm)].map((match) => match[1]?.trim())).toEqual([
      'The problem',
      'A complete program',
      'The steps',
      'Failure cases',
      'Next guide',
    ])
    expect(read('packages/governance/README.md')).toContain(
      '](https://github.com/belenos-org/lugos/blob/main/docs/guides/governance.md)',
    )
    expect(read('examples/guides.test.ts')).toContain('expect(packages).toHaveLength(16)')
    // The M14 sections of the other guides are level-3 headings under "The steps" (FR-GD1).
    for (const [name, heading] of [
      ['hitl', '### Keep runs and approvals per tenant'],
      ['testing', '### Check a managed store with the lifecycle contracts'],
      ['otel', '### Record the GenAI metrics'],
      ['otel', '### Propagate trace context'],
      ['mcp', '### Propagate trace context to the server'],
    ] as const) {
      const text = read(`docs/guides/${name}.md`)
      const steps = text.indexOf('\n## The steps\n')
      const failures = text.indexOf('\n## Failure cases\n')
      const at = text.indexOf(`\n${heading}\n`)
      expect(at, `${name}: ${heading}`).toBeGreaterThan(steps)
      expect(at, `${name}: ${heading}`).toBeLessThan(failures)
    }

    const rows = glossaryRows()
    const TERMS = [
      'Managed store',
      'Store scope',
      'Record labels',
      'Scoped view',
      'Updated time',
      'Store summary',
      'List',
      'Prune',
      'Forget',
      'Audit entry',
      'Audit sink',
      'Audited agent',
      'Audited desk',
      'Encrypted store',
      'Envelope',
      'Key ring',
      'Sealed field',
      'Opaque field contract',
      'GenAI metrics',
      'Trace carrier',
      '`audit_failed`',
      '`store_key_unavailable`',
      '`store_decrypt_failed`',
    ]
    expect(TERMS.filter((term) => !rows.has(term))).toEqual([])
    expect(rows.get('Store scope')).toContain('instrumentation scope')
    expect(rows.get('Record labels')).toContain('prompt label')
    expect(rows.get('Prompt label')).toContain('record labels')
  })

  it('FR-GOV31: given the red-evidence record of M14, when it is read, then each capability of FR-GOV31 has a row whose first test exists and carries its criterion, and whose API element missing at badfabc is now in its snapshot', () => {
    const CAPABILITIES = [
      'FR-GOV2',
      'FR-GOV3',
      'FR-GOV4',
      'FR-GOV5',
      'FR-GOV6',
      'FR-GOV10',
      'FR-GOV11',
      'FR-GOV12',
      'FR-GOV13',
      'FR-GOV14',
      'FR-GOV15',
      'FR-GOV24',
      'FR-GOV17',
      'FR-GOV19',
      'FR-GOV20',
      'FR-GOV21',
      'FR-GOV22',
      'FR-GOV23',
      'FR-GOV25',
      'FR-GOV26',
    ]
    const rows = read('docs/context/usage/m14-red-evidence.md')
      .split('\n')
      .map((line) =>
        line.match(
          /^\| [^|]+ \| (FR-GOV\d+) \| `([^`]+)` \| `(api\/[^`]+)` \| `([^`]+)` \| [^|]+ \|$/,
        ),
      )
      .flatMap((match) =>
        match
          ? [{ id: match[1] ?? '', file: match[2] ?? '', api: match[3] ?? '', missing: match[4] }]
          : [],
      )

    expect([...new Set(rows.map((row) => row.id))].sort()).toEqual([...CAPABILITIES].sort())
    for (const { id, file, api, missing } of rows) {
      expect(existsSync(join(root, resolveReference(file))), file).toBe(true)
      expect(read(file), file).toMatch(new RegExp(`['"\`]${id}: given`))
      // A member is named `Type.member`: the snapshot declares the member's own name.
      const name = (missing ?? '').split('.').at(-1) ?? ''
      expect(read(api), `${api}: ${missing}`).toMatch(new RegExp(`\\b${name}\\b`))
    }
  })
})

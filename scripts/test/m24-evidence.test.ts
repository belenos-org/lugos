// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The evidence of M24 (plan.md, "M24 — specification"; ADR 0030). FR-STO0: `@lugos/stores` depends
// on lugos only, in every language that has it; no published manifest of M24's base gains a
// third-party dependency, the core's included, nor holds a database client; the development tools
// gain at most the clients ADR 0030 Q7 names; and the pin window holds M24 entries only on the new
// package, on the contract `testing` ships and on the pinned tests that count the packages.
// FR-STO20: the red-evidence record. This file is new after the pin `0cbacf6b`.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseMilestones } from '../lib/criteria.ts'
import { REPOSITORY } from '../lib/layout.ts'
import { checkReference, type PinWindow, readPin, readWindow } from '../lib/pin.ts'

const read = (path: string) => readFileSync(join(REPOSITORY, path), 'utf8')
const exists = (path: string) => existsSync(join(REPOSITORY, path))
const IN_EXIT = /^(?:in exit|done)\b/i
const RECORD = 'docs/context/usage/m24-red-evidence.md'
const decisions = read('docs/context/decisions.md')
const m24 = parseMilestones(read('docs/context/plan.md'), 24).find(({ name }) => name === 'M24')

/** The pin M24 starts from. */
const BASE_PIN = '0cbacf6b'
const APPROVED = { date: '12 Dec', decision: 'Maintainer: M24 approved' }
/** The rows under which the two tests of the size targets change (T1, T2). */
const SIZES = 'Maintainer: M24 sizes of testing and core'
const STORES_SIZE = 'Maintainer: size of @lugos/stores'
const SIZE_FILES = new Set(['scripts/test/m20-evidence.test.ts', 'scripts/test/size.test.ts'])
const TASK = /^M24 T\d+[a-z]?\b/
/** The covered files each task may change or add: each later task adds its own here. */
const PACKAGE = /^(?:packages\/stores\/|api\/stores\.d\.ts$)/
const FILES = new Set([
  // The contract of `RecordStorage`, beside the other store contracts.
  'packages/testing/src/contracts.ts',
  'packages/testing/src/record-storage-contract.ts',
  'packages/testing/src/record-storage-race.ts',
  'packages/testing/src/record-storage.ts',
  'api/testing.d.ts',
  // The pinned tests that count the packages or their entry points, or list them by name.
  'examples/guides.test.ts',
  'examples/no-side-effects.test.ts',
  ...['aliases', 'layout', 'licences', 'm12-evidence', 'm13-evidence', 'm14-evidence', 'pack'].map(
    (name) => `scripts/test/${name}.test.ts`,
  ),
  ...['m16-recipes', 'release-config', 'release-version', 'usage-docs'].map(
    (name) => `scripts/test/${name}.test.ts`,
  ),
  'scripts/test/pack/smoke.test.ts',
  ...SIZE_FILES,
  // T4: the parties, the approver, `authorize` and `ctx.approval` (FR-STO16, FR-STO17).
  ...['core', 'elysia', 'governance', 'hitl'].map((name) => `api/${name}.d.ts`),
  ...['decision', 'events', 'run-state', 'transition'].map(
    (name) => `packages/core/src/domain/${name}.ts`,
  ),
  ...['approval-store', 'middleware', 'run-store', 'tool'].map(
    (name) => `packages/core/src/ports/${name}.ts`,
  ),
  'packages/core/src/index.ts',
  'packages/core/src/runtime/agent.ts',
  'packages/core/src/runtime/loop.ts',
  'packages/core/test/unit/authorize.test.ts',
  'packages/core/test/usage/check-a-right-before-an-approved-call-starts.test.ts',
  'packages/hitl/src/domain/requests.ts',
  'packages/hitl/src/domain/task-status.ts',
  'packages/hitl/src/runtime/approvals.ts',
  'packages/hitl/src/runtime/save-port.ts',
  ...['authorize', 'parties', 'right-histories'].map(
    (name) => `packages/hitl/test/acceptance/${name}.test.ts`,
  ),
  'packages/hitl/test/support/right-histories.ts',
  'packages/hitl/test/support/rights.ts',
  'packages/hitl/test/usage/keep-who-asked-and-who-approved.test.ts',
  'packages/governance/src/domain/audit.ts',
  'packages/governance/src/runtime/audited-agent.ts',
  'packages/governance/src/runtime/audited-desk.ts',
  'packages/governance/src/runtime/encrypted.ts',
  'packages/governance/test/acceptance/parties.test.ts',
  'packages/governance/test/acceptance/sealed-references.test.ts',
  'packages/governance/test/unit/sealed-right-histories.test.ts',
  'packages/ag-ui/src/domain/mapping.ts',
  'packages/elysia/src/runtime/router.ts',
  'packages/elysia/test/acceptance/approver.test.ts',
  'packages/testing/src/store-contracts.ts',
  'packages/testing/test/contracts/party-fields.test.ts',
])

const hasRow = (rows: string, date: string, decision: string) =>
  rows.split('\n').some((line) => line.startsWith(`| ${date} | **${decision}`))

/** The M24 entries of the window that break FR-STO0; once the pin `moved`, any M24 entry left. */
function windowProblems(window: PinWindow, rows: string, moved: boolean): string[] {
  const problems: string[] = []
  for (const [id, changes] of Object.entries(window)) {
    for (const { task, date, decision } of changes) {
      if (!TASK.test(task)) continue
      if (moved) problems.push(`${id}: still lists ${task} after the pin moved`)
      else if (!PACKAGE.test(id) && !FILES.has(id)) problems.push(`${id}: outside the files of M24`)
      else {
        const row = !SIZE_FILES.has(id)
          ? APPROVED.decision
          : decision === STORES_SIZE
            ? STORES_SIZE
            : SIZES
        if (decision !== row || !hasRow(rows, date, decision)) {
          problems.push(`${id}: ${task} cites "${decision}", not "${row}"`)
        }
      }
    }
  }
  return problems
}

type Manifests = Readonly<Record<string, string>>
/** The third-party names a published manifest asks for at run time, peers and extras included. */
function runtimeDependencies(path: string, text: string): string[] {
  if (path.endsWith('package.json')) {
    const manifest = JSON.parse(text) as Record<string, Record<string, string> | undefined>
    return ['dependencies', 'peerDependencies', 'optionalDependencies']
      .flatMap((key) => Object.keys(manifest[key] ?? {}))
      .filter((name) => !name.startsWith('@lugos/'))
  }
  const section = (header: string) =>
    new RegExp(`^\\[${header}\\]\\n([\\s\\S]*?)(?=^\\[|(?![\\s\\S]))`, 'm').exec(text)?.[1] ?? ''
  const names = path.endsWith('Cargo.toml')
    ? [...section('dependencies').matchAll(/^([\w-]+)(?:\.workspace)?\s*=/gm)]
    : [
        ...(/^dependencies = \[([\s\S]*?)\]$/m.exec(section('project'))?.[1] ?? '').matchAll(
          /"([\w.-]+)/g,
        ),
        ...section('project\\.optional-dependencies').matchAll(/"([\w.-]+)/g),
      ]
  return names.map((match) => match[1] ?? '').filter((name) => !name.startsWith('lugos-'))
}

/** The names the workspaces ask for as development tools, by language. */
function developmentTools(manifests: Manifests): Record<string, string[]> {
  const root = JSON.parse(manifests['package.json'] ?? '{}') as {
    devDependencies?: Record<string, string>
  }
  const group = /^dev = \[([\s\S]*?)^\]$/m.exec(manifests['python/pyproject.toml'] ?? '')?.[1] ?? ''
  const crates = Object.entries(manifests).filter(([path]) => path.endsWith('Cargo.toml'))
  const dev = crates.flatMap(([, text]) =>
    [...text.matchAll(/^\[dev-dependencies\]\n([\s\S]*?)(?=^\[|(?![\s\S]))/gm)].flatMap((block) =>
      [...(block[1] ?? '').matchAll(/^([\w-]+)(?:\.workspace)?\s*=/gm)].map((match) => match[1]),
    ),
  )
  const clean = (names: readonly (string | undefined)[]) =>
    [...new Set(names.filter((name) => name !== undefined))]
      .filter((name) => !/^(?:@lugos\/|lugos-)/.test(name))
      .sort()
  return {
    typescript: clean(Object.keys(root.devDependencies ?? {})),
    python: clean([...group.matchAll(/"([\w.-]+)/g)].map((match) => match[1])),
    rust: clean(dev),
  }
}

/** ADR 0030 Q7: the database clients the tests may use, by language, and what types them. */
const CLIENTS: Readonly<Record<string, readonly string[]>> = {
  typescript: ['pg', '@types/pg'],
  python: ['asyncpg'],
  rust: ['rusqlite'],
}
type Base = {
  readonly published: Readonly<Record<string, readonly string[]>>
  readonly development: Readonly<Record<string, readonly string[]>>
}
/** Each published manifest's third-party names, and the development tools, at M24's base. */
const base: Base = JSON.parse(read('scripts/test/fixtures/m24-base-13d13985.json'))

/** The manifests that break FR-STO0, each naming the file and the dependency. */
function manifestProblems(manifests: Manifests): string[] {
  const problems: string[] = []
  for (const [path, text] of Object.entries(manifests)) {
    if (path === 'package.json' || path === 'python/pyproject.toml' || path === 'rust/Cargo.toml') {
      continue
    }
    const before = base.published[path] ?? []
    for (const name of runtimeDependencies(path, text)) {
      if (!before.includes(name)) problems.push(`${path}: depends on ${name}`)
    }
  }
  for (const [language, names] of Object.entries(developmentTools(manifests))) {
    for (const name of names) {
      if (!base.development[language]?.includes(name) && !CLIENTS[language]?.includes(name)) {
        problems.push(`${language}: the development tool ${name} is not a client of ADR 0030 Q7`)
      }
    }
  }
  return problems
}

/** Every manifest of the three languages, the workspace roots included, by path. */
function readManifests(): Manifests {
  const paths = ['package.json', 'python/pyproject.toml', 'rust/Cargo.toml']
  for (const [folder, name] of [
    ['typescript/packages', 'package.json'],
    ['python', 'pyproject.toml'],
    ['rust', 'Cargo.toml'],
  ] as const) {
    for (const entry of readdirSync(join(REPOSITORY, folder)).sort()) {
      if (exists(`${folder}/${entry}/${name}`)) paths.push(`${folder}/${entry}/${name}`)
    }
  }
  return Object.fromEntries(paths.map((path) => [path, read(path)]))
}

describe('M24 evidence', () => {
  it('FR-STO0: given the tree at each M24 commit, when the manifests, the graph and the pin window are read, then @lugos/stores depends on lugos only, no published manifest gains a dependency or holds a database client, the development tools gain only the clients of ADR 0030 Q7, and the window holds M24 entries on its own files only; planted ones fail, each named', async () => {
    expect(hasRow(decisions, APPROVED.date, APPROVED.decision)).toBe(true)
    const manifests = readManifests()
    const own = 'typescript/packages/stores/package.json'
    expect(Object.keys(manifests)).toContain(own)
    const graph = JSON.parse(read('dependency-graph.json')) as {
      packages: Record<string, { lugos: string[]; external: string[]; python?: string[] }>
    }
    expect(graph.packages['@lugos/stores']).toMatchObject({ lugos: ['@lugos/core'], external: [] })
    expect(graph.packages['@lugos/stores']?.python ?? []).toEqual([])
    expect(manifestProblems(manifests)).toEqual([])
    expect(
      windowProblems(readWindow(REPOSITORY), decisions, readPin(REPOSITORY) !== BASE_PIN),
    ).toEqual([])

    const edit = (path: string, from: string, to: string) => ({
      [path]: (manifests[path] ?? '').replace(from, to),
    })
    const core = 'typescript/packages/core/package.json'
    const planted = manifestProblems({
      ...manifests,
      ...edit(own, '"dependencies": {', '"dependencies": {\n"pg": "8.0.0",'),
      ...edit(core, '"dependencies": {', '"dependencies": {\n"left": "1",'),
      ...edit(
        'python/hitl/pyproject.toml',
        '[project]\n',
        '[project]\ndependencies = ["asyncpg"]\n',
      ),
      ...edit('rust/hitl/Cargo.toml', '[dependencies]\n', '[dependencies]\nrusqlite = "0.40"\n'),
      ...edit(
        'package.json',
        '"devDependencies": {',
        '"devDependencies": {"pg": "8", "mysql": "2",',
      ),
    })
    expect(planted.sort()).toEqual([
      'python/hitl/pyproject.toml: depends on asyncpg',
      'rust/hitl/Cargo.toml: depends on rusqlite',
      'typescript/packages/core/package.json: depends on left',
      'typescript/packages/stores/package.json: depends on pg',
      'typescript: the development tool mysql is not a client of ADR 0030 Q7',
    ])

    const entry = { task: 'M24 T1 (lugos-2gq.3)', ...APPROVED }
    const planned: PinWindow = {
      'packages/stores/src/index.ts': [entry, { ...entry, decision: '(agent) M24 proposed' }],
      'packages/memory/src/index.ts': [entry, { ...entry, task: 'lugos-126' }],
      'scripts/test/size.test.ts': [entry, { ...entry, decision: SIZES }],
    }
    expect(windowProblems(planned, decisions, false)).toEqual([
      'packages/stores/src/index.ts: M24 T1 (lugos-2gq.3) cites "(agent) M24 proposed", not "Maintainer: M24 approved"',
      'packages/memory/src/index.ts: outside the files of M24',
      'scripts/test/size.test.ts: M24 T1 (lugos-2gq.3) cites "Maintainer: M24 approved", not "Maintainer: M24 sizes of testing and core"',
    ])
    expect(windowProblems({ 'api/stores.d.ts': [entry] }, decisions, true)).toEqual([
      'api/stores.d.ts: still lists M24 T1 (lugos-2gq.3) after the pin moved',
    ])
  })

  it('FR-STO0: given the covered files of the tree, when they are compared with the pin record, then the window lists every one that differs or is new, and each package is within its size target', async () => {
    expect(await checkReference(REPOSITORY)).toEqual([])
  })
})

/**
 * The problems of the record, a table `| Criterion | First test | What was missing | Base | First
 * failing assertion |`: a row whose criterion, test, base or assertion does not hold; with
 * `complete`, also each criterion without a row.
 */
function recordProblems(
  markdown: string,
  criteria: readonly string[],
  readTest: (path: string) => string | null,
  complete: boolean,
): string[] {
  const problems: string[] = []
  const seen = new Set<string>()
  for (const [index, line] of markdown.split('\n').entries()) {
    const cells = line.startsWith('| FR-') ? line.slice(2, -2).split(' | ') : null
    if (cells === null) continue
    const [criterion = '', first = '', , commit = '', assertion = ''] = cells
    const where = `${RECORD}:${index + 1}: ${criterion}`
    if (!criteria.includes(criterion)) problems.push(`${where}: not a criterion of M24`)
    const path = /^`([^`]+)`/.exec(first)?.[1] ?? ''
    if (readTest(path)?.includes(`${criterion}: given`) !== true) {
      problems.push(`${where}: ${path || '(no test)'} does not exist or lacks the criterion`)
    }
    if (!/^`[0-9a-f]{7,40}`$/.test(commit)) problems.push(`${where}: no base commit`)
    if (assertion.trim() === '') problems.push(`${where}: no first failing assertion`)
    seen.add(criterion)
  }
  if (complete) {
    for (const criterion of criteria) {
      if (!seen.has(criterion)) problems.push(`${RECORD}: no row for ${criterion}`)
    }
  }
  return problems
}

describe('the M24 red-evidence record', () => {
  it('FR-STO20: given the red-evidence record, when the evidence test reads it, then each row names a criterion of M24, a test that exists and carries it, its base commit and its first failing assertion, and the record is complete once M24 is in exit; planted rows fail, each named', () => {
    expect(exists(RECORD)).toBe(true)
    const criteria = m24?.ids ?? []
    expect(criteria).toContain('FR-STO25')
    const readTest = (path: string) => (path !== '' && exists(path) ? read(path) : null)
    const record = read(RECORD)
    for (const criterion of ['FR-STO0', 'FR-STO1', 'FR-STO20']) {
      expect(record).toContain(`\n| ${criterion} | `)
    }
    const inExit = IN_EXIT.test(m24?.status ?? '')
    expect(recordProblems(record, criteria, readTest, inExit)).toEqual([])

    const self = '`scripts/test/m24-evidence.test.ts`'
    const planted = [
      `| FR-STO0 | ${self} | x | \`13d13985\` | y |`,
      `| FR-STO2 | ${self} | x | \`HEAD\` |  |`,
      '| FR-STO99 | `no/such.ts` | x | `13d13985` | y |',
    ].join('\n')
    const problems = recordProblems(planted, criteria, readTest, true)
    expect(problems.slice(0, 5)).toEqual([
      `${RECORD}:2: FR-STO2: scripts/test/m24-evidence.test.ts does not exist or lacks the criterion`,
      `${RECORD}:2: FR-STO2: no base commit`,
      `${RECORD}:2: FR-STO2: no first failing assertion`,
      `${RECORD}:3: FR-STO99: not a criterion of M24`,
      `${RECORD}:3: FR-STO99: no/such.ts does not exist or lacks the criterion`,
    ])
    expect(problems).toContain(`${RECORD}: no row for FR-STO25`)
    expect(problems).not.toContain(`${RECORD}: no row for FR-STO0`)
  })
})

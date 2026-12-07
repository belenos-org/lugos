// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The evidence of M16 (ADR 0020). FR-FU17: the pin move of T12. The pin names the window's last
// commit, its record holds the hashes and `meta` of that commit (the `pin` stage of
// `scripts/ci-local.sh` checks them against git), the window is empty, no covered file differs
// from the pin, and the event fixtures hold the two scenarios of S1, which the Python and Rust
// implementations replay. This file is new after the pin, so the record does not cover it.
// FR-FU18 (T13): the red-evidence record `docs/context/usage/m16-red-evidence.md` names, for every
// criterion of M16, a first test observed red, which exists and carries its criterion; each
// capability's API element is now in its snapshot (that it was absent at `3213bca1` is checked
// with git on the host and recorded there, since the images have no git); every new export of
// the three languages is used by a usage test or excluded with a reason; the glossary has the
// four terms of ADR 0020, once each.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseMilestones } from '../lib/criteria.ts'
import { REPOSITORY, resolveReference } from '../lib/layout.ts'
import { runParityCheck } from '../lib/parity.ts'
import {
  checkPinAgreement,
  checkReference,
  isAllowedOutside,
  readPin,
  readPinRecord,
  readWindow,
} from '../lib/pin.ts'
import { checkUsage } from '../lib/usage.ts'
import { checkPythonUsage } from '../lib/usage-python.ts'
import { checkRustUsage } from '../lib/usage-rust.ts'

const read = (path: string) => readFileSync(join(REPOSITORY, path), 'utf8')
const exists = (path: string) => existsSync(join(REPOSITORY, resolveReference(path)))
const readReference = (path: string) =>
  readFileSync(join(REPOSITORY, resolveReference(path)), 'utf8')

/** The two event fixtures FR-FU17 adds, with the reference test file each reproduces. */
const SCENARIOS = {
  'interrupt-order/two-requests-in-one-batch.jsonl':
    'packages/core/test/unit/interrupt-order.test.ts',
  'unsaved-usage/failed-settle-save.jsonl': 'packages/core/test/unit/unsaved-usage.test.ts',
} as const

/** The reference test files that entered the spec suite with the pin move. */
const NEW_FILES = [
  'packages/core/test/unit/failed-save-usage.test.ts',
  'packages/core/test/unit/interrupt-order.test.ts',
  'packages/core/test/unit/unsaved-usage.test.ts',
  'packages/otel/test/acceptance/evaluation-redact.test.ts',
  'packages/rag/test/usage/check-a-listable-vector-store-with-the-contract.test.ts',
  'packages/testing/test/contracts/listable-vector-port-cases.test.ts',
  'packages/testing/test/usage/list-the-documents-of-a-memory-vector-port.test.ts',
]

type Line = Record<string, unknown>
const lines = (fixture: string): Line[] =>
  read(`conformance/fixtures/events/${fixture}`)
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line) as Line)

/** A Markdown table: its header cells and its rows' cells, without the outer pipes. */
type Table = { heading: string; header: string[]; rows: string[][] }

/** The tables of a Markdown text, each with the level-2 heading above it. */
function tablesOf(markdown: string): Table[] {
  const tables: Table[] = []
  let heading = ''
  let current: Table | null = null
  const lines = markdown.split('\n')
  for (const [index, line] of lines.entries()) {
    if (line.startsWith('## ')) heading = line.slice(3)
    if (line.startsWith('|---')) continue
    if (!line.startsWith('| ')) {
      current = null
      continue
    }
    const cells = line.slice(2, -2).split(' | ')
    if (current === null) {
      if (!lines[index + 1]?.startsWith('|---')) continue
      current = { heading, header: cells, rows: [] }
      tables.push(current)
    } else current.rows.push(cells)
  }
  return tables
}

/** The values of a cell's code spans, up to the first ` (` outside them. */
function spans(cell: string): string[] {
  let inCode = false
  let end = cell.length
  for (let index = 0; index < cell.length; index += 1) {
    if (cell[index] === '`') inCode = !inCode
    else if (!inCode && cell.startsWith(' (', index)) {
      end = index
      break
    }
  }
  return [...cell.slice(0, end).matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? '')
}

/**
 * A snapshot cell: `none …`, or the snapshot's path in a code span, then its elements in code
 * spans between the parentheses that follow it.
 */
function snapshotCell(cell: string): { path: string; elements: string[] } | null {
  if (/^none\b/.test(cell)) return null
  const match = /^`([^`]+)` \((.*)\)$/.exec(cell)
  if (!match?.[1] || match[2] === undefined) return { path: '', elements: [] }
  return {
    path: match[1],
    elements: [...match[2].matchAll(/`([^`]+)`/g)].map((element) => element[1] ?? ''),
  }
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Whether a snapshot holds `element`: `name(arg)`, a line that calls `name(` with `arg`;
 * `Owner.member`, a member of the declaration of `Owner` (the lines below it up to the next
 * unindented one); otherwise the text itself, not inside a longer identifier.
 */
function snapshotHolds(snapshot: string, element: string): boolean {
  const lines = snapshot.split('\n')
  const call = /^([\w.:]+)\((\w+)\)$/.exec(element)
  if (call?.[1] && call[2]) {
    const [name, argument] = [call[1], call[2]]
    return lines.some(
      (line) => line.includes(`${name}(`) && new RegExp(`\\b${argument}\\b`).test(line),
    )
  }
  const member = /^(\w+)\.(\w+)$/.exec(element)
  if (member?.[1] && member[2]) {
    const owner = new RegExp(`\\b(?:interface|type|class|function)\\s+${member[1]}\\b`)
    const start = lines.findIndex((line) => owner.test(line))
    if (start === -1) return false
    const end = lines.findIndex((line, index) => index > start && /^\S/.test(line))
    return lines
      .slice(start, end === -1 ? undefined : end + 1)
      .some((line, index) => index > 0 && new RegExp(`\\b${member[2]}\\b`).test(line))
  }
  return new RegExp(`(?<![\\w])${escapeRegExp(element)}(?![\\w])`).test(snapshot)
}

/** The languages in which each capability has its first red (the specification's criteria). */
const LANGUAGES: Record<string, readonly string[]> = {
  'FR-FU3': ['TypeScript', 'Python', 'Rust'],
  'FR-FU4': ['TypeScript', 'Python', 'Rust'],
  'FR-FU5': ['Python', 'Rust'],
  'FR-FU6': ['TypeScript'],
  'FR-FU7': ['TypeScript'],
  'FR-FU8': ['TypeScript'],
  'FR-FU9': ['TypeScript'],
  'FR-FU10': ['TypeScript', 'Python', 'Rust'],
  'FR-FU11': ['TypeScript', 'Python', 'Rust'],
  'FR-FU12': ['TypeScript', 'Python', 'Rust'],
  'FR-FU13': ['Rust'],
  'FR-FU14': ['Rust'],
  'FR-FU15': ['TypeScript'],
  'FR-FU19': ['Python'],
}

/** The exports M16 adds, read from the snapshots' diff since `3213bca1`. */
const NEW_EXPORTS = {
  typescript: {
    '@lugos/rag .': ['ListableVectorPort'],
    '@lugos/testing .': ['ListableVectorPortShape'],
    '@lugos/testing ./contracts': ['ListableVectorPortShape', 'listableVectorPortContract'],
  },
  python: {
    'python/core': ['json_text'],
    'python/rag': ['DocumentPage', 'ListableVectorPort', 'ListedDocument'],
    'python/testing': [
      'DocumentPageShape',
      'ListableVectorPortShape',
      'ListedDocumentShape',
      'listable_vector_port_contract',
    ],
  },
  rust: {
    'lugos-core': ['History'],
    'lugos-otel': ['EvaluationEventOptions'],
    'lugos-rag': ['DocumentListQuery', 'DocumentPage', 'ListableVectorPort', 'ListedDocument'],
    'lugos-testing': [
      'DocumentListQueryShape',
      'DocumentPageShape',
      'ListableVectorPortShape',
      'ListedDocumentShape',
      'listable_vector_port_contract',
    ],
  },
} as const

type Coverage = {
  used: readonly string[]
  excluded: readonly { name: string }[]
  missing: readonly string[]
}
/** The names of `names` a coverage row neither uses nor excludes, and the row's missing names. */
const uncovered = (row: Coverage | undefined, names: readonly string[]) =>
  row === undefined
    ? ['(no row)']
    : [
        ...row.missing,
        ...names.filter(
          (name) => !row.used.includes(name) && !row.excluded.some((item) => item.name === name),
        ),
      ]

describe('M16 evidence', () => {
  it('FR-FU17: given the pin move after the window last commit X, when the evidence test runs, then conformance/pin.json and PIN name X, its record holds the hashes and meta of X, the window lists no M16 change (an entry of a later milestone, each checked against its decisions row, is allowed: maintainer, 7 Dec, "M18 T1: FR-FU17 narrowed to M16") and no covered file differs from X outside the window, the spec suite holds the reference test files of M16, each ported in both parity maps or carrying a ts-only or divergence gap, and the event fixtures hold a batch with two approval requests, exact under every completion order, and a save that fails while usage is held, which the Python and Rust implementations replay', async () => {
    const pin = readPin(REPOSITORY)
    const record = readPinRecord(REPOSITORY, pin)
    expect(record.commit).toBe(pin)
    expect(Object.keys(record.files).length).toBeGreaterThan(700)
    expect(record.meta.coreLines).toBe(record.meta.sizes.core?.[0])
    expect(checkPinAgreement(REPOSITORY)).toEqual([])
    const laterMilestone = /^M(?:1[7-9]|[2-9]\d)\b/
    // An entry the maintainer allowed outside any milestone is not an M16 change (decisions,
    // 7 Dec, "Maintainer: documents may name other frameworks").
    const m16Changes = Object.entries(readWindow(REPOSITORY)).filter(([id, changes]) =>
      changes.some((change) => !laterMilestone.test(change.task) && !isAllowedOutside(id, change)),
    )
    expect(m16Changes).toEqual([])
    expect(await checkReference(REPOSITORY)).toEqual([])

    const suite: { pin: string; files: { path: string }[] } = JSON.parse(
      read('conformance/spec-suite.json'),
    )
    expect(suite.pin).toBe(pin)
    const paths = suite.files.map((file) => file.path)
    for (const file of NEW_FILES) expect(paths, file).toContain(file)
    for (const language of ['python', 'rust']) {
      const map = read(`conformance/parity/${language}.md`)
      for (const file of NEW_FILES) expect(map, `${language}: ${file}`).toContain(`| \`${file}\``)
    }
    const parity = await runParityCheck(REPOSITORY)
    expect(parity.err).toEqual([])
    expect(parity.exitCode).toBe(0)

    // The two scenarios: exact, named after their reference entries, at the pin.
    for (const [fixture, source] of Object.entries(SCENARIOS)) {
      const [header, ...events] = lines(fixture)
      expect(header, fixture).toMatchObject({ pin, source, order: 'exact', driver: 'code' })
      const titles = suite.files.find((file) => file.path === source) as
        | { entries: { title?: string }[] }
        | undefined
      expect(titles?.entries.map((entry) => entry.title)).toContain(header?.title)
      expect(events.length, fixture).toBeGreaterThan(0)
    }
    const [, ...batch] = lines('interrupt-order/two-requests-in-one-batch.jsonl')
    const asked = batch
      .filter((line) => line.type === 'interrupt')
      .map((line) => {
        const request = line.request as { call: { callId: string }; requestId: string }
        return [request.call.callId, request.requestId]
      })
    expect(asked).toEqual([
      ['c0', 'id-3'],
      ['c2', 'id-4'],
    ])
    const [, ...unsaved] = lines('unsaved-usage/failed-settle-save.jsonl')
    expect(unsaved.map((line) => line.type ?? Object.keys(line)[0])).toEqual([
      'run.started',
      'step.started',
      'usage',
      'tool.call',
      'usage',
      'run.error',
      'result',
    ])
    expect((unsaved[5]?.error as { code?: string } | undefined)?.code).toBe('run_store_failed')

    // The implementations replay both fixtures.
    const python = read('python/testing/tests/support/core_scenarios.py')
    for (const fixture of Object.keys(SCENARIOS)) expect(python, fixture).toContain(`"${fixture}"`)
    expect(read('rust/core/tests/unit_interrupt_order.rs')).toContain(
      'conformance/fixtures/events/interrupt-order/two-requests-in-one-batch.jsonl',
    )
    expect(read('rust/core/tests/unit_unsaved_usage.rs')).toContain(
      'conformance/fixtures/events/unsaved-usage/failed-settle-save.jsonl',
    )
  })
  it('FR-FU18: given the red-evidence record docs/context/usage/m16-red-evidence.md, the new exports and the glossary, when the evidence test and check-usage run, then every M16 criterion has a first red whose test exists and carries the criterion, each capability of FR-FU3 to FR-FU14 and FR-FU19 has its row in each of its languages with its API element in its snapshot, every new export of the three languages is used by a usage test or excluded with a reason, and the glossary has Pin window, Pin record, Resume refusal and Document listing once each', () => {
    const m16 = parseMilestones(read('docs/context/plan.md')).find(
      (milestone) => milestone.name === 'M16',
    )
    const criteria = m16?.ids ?? []
    expect(criteria).toEqual(Array.from({ length: 20 }, (_, n) => `FR-FU${n}`))

    const tables = tablesOf(read('docs/context/usage/m16-red-evidence.md'))
    const problems: string[] = []
    const observed = new Set<string>()
    const languages = new Map<string, Set<string>>()
    for (const { heading, header, rows } of tables) {
      const column = (name: string) => header.indexOf(name)
      if (column('Criterion') === -1 || column('First test') === -1) continue
      for (const cells of rows) {
        const where = `${heading}: ${cells[0]}`
        if (cells.length !== header.length) problems.push(`${where}: ${cells.length} cells`)
        const ids = [...(cells[column('Criterion')] ?? '').matchAll(/FR-FU\d+/g)].map((m) => m[0])
        const tests = spans(cells[column('First test')] ?? '').filter((span) => /\.\w+$/.test(span))
        if (tests.length === 0) problems.push(`${where}: no test file`)
        for (const test of tests) {
          if (!exists(test)) problems.push(`${where}: ${test} does not exist`)
          else
            for (const id of ids) {
              if (!new RegExp(`\\b${id}:`).test(readReference(test)))
                problems.push(`${where}: ${test} does not carry ${id}`)
            }
        }
        if (!/^`[0-9a-f]{8}`/.test(cells[column('Base')] ?? '')) problems.push(`${where}: no base`)
        for (const id of ids) {
          observed.add(id)
          const language = cells[column('Language')]
          if (language !== undefined) {
            languages.set(id, (languages.get(id) ?? new Set()).add(language))
          }
        }
        if (column('Snapshot') === -1) continue
        const snapshot = snapshotCell(cells[column('Snapshot')] ?? '')
        if (snapshot === null) continue
        if (!exists(snapshot.path) || snapshot.elements.length === 0) {
          problems.push(`${where}: snapshot cell not read`)
          continue
        }
        const text = readReference(snapshot.path)
        for (const element of snapshot.elements) {
          if (!snapshotHolds(text, element))
            problems.push(`${where}: ${snapshot.path} lacks ${element}`)
        }
      }
    }
    expect(problems).toEqual([])
    expect(criteria.filter((id) => !observed.has(id))).toEqual([])
    for (const [id, expected] of Object.entries(LANGUAGES)) {
      expect([...(languages.get(id) ?? [])].sort(), id).toEqual([...expected].sort())
    }

    const typescript = checkUsage(REPOSITORY)
    expect(typescript.violations).toEqual([])
    for (const [key, names] of Object.entries(NEW_EXPORTS.typescript)) {
      const row = typescript.coverage.find((entry) => `${entry.package} ${entry.entry}` === key)
      expect(uncovered(row, names), key).toEqual([])
    }
    const python = checkPythonUsage(REPOSITORY)
    expect(python.problems).toEqual([])
    for (const [key, names] of Object.entries(NEW_EXPORTS.python)) {
      expect(
        uncovered(
          python.rows.find((row) => row.package === key),
          names,
        ),
        key,
      ).toEqual([])
    }
    const rust = checkRustUsage(REPOSITORY)
    expect(rust.problems).toEqual([])
    for (const [key, names] of Object.entries(NEW_EXPORTS.rust)) {
      expect(
        uncovered(
          rust.coverage.find((row) => row.crate === key),
          names,
        ),
        key,
      ).toEqual([])
    }

    const terms = read('docs/context/glossary.md')
      .split('\n')
      .flatMap((line) => /^\| \*\*(.+?)\*\* \|/.exec(line)?.[1] ?? [])
    for (const term of ['Pin window', 'Pin record', 'Resume refusal', 'Document listing']) {
      expect(terms.filter((name) => name === term).length, term).toBe(1)
    }
  })
})

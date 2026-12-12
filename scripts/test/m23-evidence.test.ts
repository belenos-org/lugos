// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The evidence of M23 (ADR 0029). FR-PLG0: while the pin is the one M23 started from, the window
// holds M23 entries only on the pinned gate tests ADR 0029 §9 names, under the maintainer's rows, so
// no reference package changes; until M23 is done, the two locks hold their base's registry packages,
// and beside them FastAPI's eleven distributions and axum's ten crates only. FR-PLG1: the licence
// exception. FR-PLG2: the frameworks stay out of the protocol packages. FR-PLG14: the red-evidence
// record. This file is new after the pin `7d504734`.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseMilestones } from '../lib/criteria.ts'
import { parsePythonGraph, scanPythonGraph } from '../lib/deps-python.ts'
import { parseRustGraph, scanRust } from '../lib/deps-rust.ts'
import { REPOSITORY } from '../lib/layout.ts'
import {
  checkPythonClosureLicences,
  checkPythonLicences,
  lockedPythonPackages,
  parseDistMetadata,
} from '../lib/licences-python.ts'
import { checkRustLicences } from '../lib/licences-rust.ts'
import { presentWave5 } from '../lib/parity.ts'
import { checkReference, type PinWindow, readPin, readWindow } from '../lib/pin.ts'

const read = (path: string) => readFileSync(join(REPOSITORY, path), 'utf8')
const exists = (path: string) => existsSync(join(REPOSITORY, path))
const IN_EXIT = /^(?:in exit|done)\b/i
const DONE = /^done\b/i
const RECORD = 'docs/context/usage/m23-red-evidence.md'
const decisions = read('docs/context/decisions.md')
const m23 = parseMilestones(read('docs/context/plan.md'), 23).find(({ name }) => name === 'M23')

/** The pin M23 starts from and keeps until its data-only move (ADR 0029 §9). */
const BASE_PIN = '7d504734'
type Base = {
  readonly commit: string
  readonly python: readonly string[]
  readonly rust: readonly string[]
}
/** The registry packages of both locks at M23's base: name, version and, in Rust, checksum. */
const base: Base = JSON.parse(read('scripts/test/fixtures/m23-base-00c0de17.json'))
const TASK = /^M23 T\d+[a-z]?\b/
const APPROVED = { date: '12 Dec', decision: 'Maintainer: M23 approved' }
/** His answer to Q5, on what T1's plant found (ADR 0029 §9, second table). */
const Q5 = { date: '12 Dec', decision: 'Maintainer: M23 Q5 approved' }
/** The pinned files M23 may change (ADR 0029 §9), by name under `scripts/test/`. */
const FILES = new Set(
  [
    ...['python-test', 'rust-test', 'size-languages', 'size-rust', 'readme-languages'],
    ...['readme-rust', 'rust-workspace', 'sbom-ports', 'deps-languages', 'usage-languages'],
    ...['deps-python-edges', 'licences-rust', 'm18-evidence', 'm19-evidence', 'm21-evidence'],
    ...['m22-evidence', 'parity', 'parity-wave3', 'parity-rust-wave4'],
  ].map((name) => `scripts/test/${name}.test.ts`),
)
/** What each lock gains (ADR 0029, facts 2 and 4). */
const NEW = {
  python: [
    ...['annotated-doc', 'annotated-types', 'anyio', 'fastapi', 'idna', 'opentelemetry-api'],
    ...['pydantic', 'pydantic-core', 'starlette', 'typing-extensions', 'typing-inspection'],
  ],
  rust: [
    ...['axum', 'axum-core', 'http-body', 'http-body-util', 'matchit', 'mime', 'sync_wrapper'],
    ...['tower', 'tower-layer', 'tower-service'],
  ],
}

/** The files he approved with Q5: three of their own, and three `FILES` already holds. */
const Q5_FILES = new Set(
  [
    ...['licences-languages', 'release-set', 'parity-wave4'],
    ...['m19-evidence', 'm21-evidence', 'm22-evidence'],
  ].map((name) => `scripts/test/${name}.test.ts`),
)

const hasRow = (rows: string, date: string, decision: string) =>
  rows.split('\n').some((line) => line.startsWith(`| ${date} | **${decision}`))

/** The problems of the window: an M23 entry that breaks FR-PLG0, or, once `moved`, any left. */
function windowProblems(window: PinWindow, rows: string, moved: boolean): string[] {
  const problems: string[] = []
  for (const [id, changes] of Object.entries(window)) {
    for (const { task, date, decision } of changes) {
      if (!TASK.test(task)) {
        if (moved && decision.startsWith('Maintainer:') && hasRow(rows, date, decision)) continue
        problems.push(`${id}: changed by ${task}, not an M23 task`)
      } else if (moved) problems.push(`${id}: still lists ${task} after the pin moved`)
      else if (!FILES.has(id) && !Q5_FILES.has(id))
        problems.push(`${id}: outside the files ADR 0029 §9 names`)
      else {
        const allowed = [
          ...(FILES.has(id) ? [APPROVED.decision] : []),
          ...(Q5_FILES.has(id) ? [Q5.decision] : []),
        ]
        if (!allowed.includes(decision) || !hasRow(rows, date, decision)) {
          problems.push(`${id}: ${task} cites "${decision}", not "${allowed.join('" or "')}"`)
        }
      }
    }
  }
  return problems
}

/** A `Cargo.lock`'s registry packages, as the base fixture holds them. */
const cargoRegistry = (lock: string): string[] =>
  lock
    .split('[[package]]')
    .slice(1)
    .flatMap((block) => {
      const field = (key: string) => new RegExp(`^${key} = "([^"]*)"`, 'm').exec(block)?.[1]
      return field('source') === undefined
        ? []
        : [`${field('name')} ${field('version')} ${field('checksum')}`]
    })
const uvRegistry = (lock: string): string[] =>
  lockedPythonPackages(lock).map(({ name, version }) => `${name} ${version}`)

/**
 * The problems of one lock: a base package changed or gone, one neither the base's nor allowed,
 * and an allowed one absent once the package that needs it exists (`complete`).
 */
function lockProblems(
  lock: string,
  packages: readonly string[],
  before: readonly string[],
  allowed: readonly string[],
  complete: boolean,
): string[] {
  const name = (entry: string) => entry.split(' ')[0] ?? ''
  const added = packages.filter((entry) => !before.includes(entry)).map(name)
  return [
    ...before
      .filter((entry) => !packages.includes(entry))
      .map((entry) => `${lock}: ${name(entry)} of M23's base changed or is gone`),
    ...added
      .filter((entry) => !allowed.includes(entry))
      .map((entry) => `${lock}: ${entry} is not among the packages ADR 0029 names`),
    ...allowed
      .filter((entry) => complete && !added.includes(entry))
      .map((entry) => `${lock}: lacks ${entry}`),
  ]
}

describe('M23 evidence', () => {
  it('FR-PLG0: given the tree at each M23 commit, when m23-evidence reads the window and both locks, then no reference package changes, the pinned files in the window are those ADR 0029 §9 names, uv.lock gains FastAPI’s eleven distributions and Cargo.lock axum’s ten crates, and nothing else; planted entries and packages outside fail, each named', async () => {
    expect(hasRow(decisions, APPROVED.date, APPROVED.decision)).toBe(true)
    expect(hasRow(decisions, Q5.date, Q5.decision)).toBe(true)
    expect(await checkReference(REPOSITORY)).toEqual([])
    const moved = readPin(REPOSITORY) !== BASE_PIN
    expect(windowProblems(readWindow(REPOSITORY), decisions, moved)).toEqual([])
    const python = uvRegistry(read('python/uv.lock'))
    const rust = cargoRegistry(read('rust/Cargo.lock'))
    if (DONE.test(m23?.status ?? '')) expect(moved, 'M23 is done, so the pin has moved').toBe(true)
    else {
      const hasFastapi = presentWave5(REPOSITORY, 'python').includes('fastapi')
      const hasAxum = presentWave5(REPOSITORY, 'rust').includes('axum')
      expect(lockProblems('uv.lock', python, base.python, NEW.python, hasFastapi)).toEqual([])
      expect(lockProblems('Cargo.lock', rust, base.rust, NEW.rust, hasAxum)).toEqual([])
    }

    const entry = { task: 'M23 T1 (lugos-6dg.1)', ...APPROVED }
    const size = 'scripts/test/size-rust.test.ts'
    expect(windowProblems({ [size]: [entry] }, decisions, false)).toEqual([])
    const planted: PinWindow = {
      [size]: [{ ...entry, decision: '(agent) M23 proposed' }],
      'packages/core/src/x.ts': [entry, { ...entry, task: 'M24 T1' }],
      'scripts/test/release-set.test.ts': [entry, { ...entry, ...Q5 }],
    }
    expect(windowProblems(planted, decisions, false)).toEqual([
      `${size}: M23 T1 (lugos-6dg.1) cites "(agent) M23 proposed", not "Maintainer: M23 approved"`,
      'packages/core/src/x.ts: outside the files ADR 0029 §9 names',
      'packages/core/src/x.ts: changed by M24 T1, not an M23 task',
      'scripts/test/release-set.test.ts: M23 T1 (lugos-6dg.1) cites "Maintainer: M23 approved", not "Maintainer: M23 Q5 approved"',
    ])
    expect(
      windowProblems({ [size]: [entry, { ...entry, task: 'M24 T1' }] }, decisions, true),
    ).toEqual([`${size}: still lists M23 T1 (lugos-6dg.1) after the pin moved`])
    expect(
      lockProblems('uv.lock', ['ruff 2', 'uvicorn 1'], ['ruff 1'], ['fastapi', 'ruff'], true),
    ).toEqual([
      "uv.lock: ruff of M23's base changed or is gone",
      'uv.lock: uvicorn is not among the packages ADR 0029 names',
      'uv.lock: lacks fastapi',
    ])
  })

  it('FR-PLG1: given typing-extensions under PSF-2.0 in a Python environment, another distribution under PSF-2.0, typing-extensions under an unlisted licence and a crate named typing-extensions under PSF-2.0, when check-licences reads them, then the first passes and the three others fail naming the package and the licence', () => {
    const reasons = (name: string, licence: string) => {
      const metadata = `Name: ${name}\nVersion: 4.16.0\nLicense-Expression: ${licence}\n\n`
      const environment = { path: 'venv', dists: [parseDistMetadata(metadata)] }
      return checkPythonLicences([], [environment]).map((item) => `${item.package}: ${item.reason}`)
    }
    expect(reasons('typing_extensions', 'PSF-2.0')).toEqual([])
    expect(reasons('other', 'PSF-2.0')).toEqual([
      'other: licence "PSF-2.0" is not in the allow-list (venv)',
    ])
    expect(reasons('typing-extensions', 'MPL-2.0')).toEqual([
      'typing-extensions: licence "MPL-2.0" is not in the allow-list (venv)',
    ])
    const crate = { name: 'typing-extensions', version: '4.16.0', license: 'PSF-2.0', source: null }
    expect(checkRustLicences([crate])).toEqual([
      {
        package: 'typing-extensions',
        version: '4.16.0',
        reason: 'licence "PSF-2.0" is not in the allow-list',
      },
    ])
    // The closure each wheel's SBOM lists reads the same table.
    const part = (name: string, licence: string) => ({
      name,
      version: '1',
      purl: name,
      licence,
      dependsOn: [],
    })
    const components = [part('typing-extensions', 'PSF-2.0'), part('other', 'PSF-2.0')]
    const closure = { root: part('lugos-fastapi', 'CECILL-C'), components }
    expect(checkPythonClosureLicences([closure]).map(({ component }) => component)).toEqual([
      'other',
    ])
  })
})

describe('the frameworks and the protocol packages', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('FR-PLG2: given a planted import fastapi in python/ag-ui/src, a planted fastapi requirement in another distribution and a planted axum in rust/ag-ui, when check-deps reads them, then each fails naming the file and the rule, and the plugins’ own use passes', async () => {
    const graph: unknown = JSON.parse(read('dependency-graph.json'))
    root = mkdtempSync(join(tmpdir(), 'lugos-plugins-'))
    const put = (path: string, text: string) => {
      mkdirSync(join(root, path, '..'), { recursive: true })
      writeFileSync(join(root, path), text)
    }
    const python = (name: string, needs: string, source: string) => {
      put(`python/${name}/pyproject.toml`, `[project]\nname = "lugos-${name}"\n${needs}`)
      put(`python/${name}/src/lugos/${name.replace('-', '_')}/_runtime/web.py`, source)
    }
    const rust = (name: string, needs: string) => {
      put(
        `rust/${name}/Cargo.toml`,
        `[package]\nname = "lugos-${name}"\n\n[dependencies]\n${needs}`,
      )
      put(`rust/${name}/src/lib.rs`, 'use lugos_hitl::desk;\n')
    }
    python(
      'fastapi',
      'dependencies = ["fastapi>=0.166.0,<1"]\n',
      'import json\nfrom fastapi import APIRouter\nfrom .wire import x\n',
    )
    rust('axum', 'axum = "0.8"\nlugos-ag-ui = "0.2"\n')
    rust('ag-ui', 'lugos-hitl = "0.2"\n')
    expect(await scanPythonGraph(root, parsePythonGraph(graph))).toEqual([])
    expect(await scanRust(root, parseRustGraph(graph))).toEqual([])

    python('ag-ui', '', 'from fastapi.routing import APIRouter\n')
    python('mcp', 'dependencies = ["fastapi"]\n', '')
    rust('ag-ui', 'axum = "0.8"\n')
    const unlisted = (name: string, key: string) =>
      `which @lugos/${name} does not list in "${key}" of dependency-graph.json`
    expect(await scanPythonGraph(root, parsePythonGraph(graph))).toEqual([
      {
        path: 'python/ag-ui/src/lugos/ag_ui/_runtime/web.py',
        reason: `line 1: imports "fastapi", ${unlisted('ag-ui', 'python')}`,
      },
      {
        path: 'python/mcp/pyproject.toml',
        reason: `depends on "fastapi", ${unlisted('mcp', 'python')}`,
      },
    ])
    expect(await scanRust(root, parseRustGraph(graph))).toEqual([
      { path: 'rust/ag-ui/Cargo.toml', reason: `depends on "axum", ${unlisted('ag-ui', 'rust')}` },
    ])
  })
})

/** The languages in which each criterion of M23 has its first red. */
const LANGUAGES: Readonly<Record<string, readonly string[]>> = {
  'FR-PLG0': ['gates'],
  'FR-PLG1': ['gates'],
  'FR-PLG2': ['gates'],
  'FR-PLG3': ['python'],
  'FR-PLG4': ['python'],
  'FR-PLG5': ['python'],
  'FR-PLG6': ['python'],
  'FR-PLG7': ['python'],
  'FR-PLG8': ['python'],
  'FR-PLG9': ['rust'],
  'FR-PLG10': ['rust'],
  'FR-PLG11': ['rust'],
  'FR-PLG12': ['rust'],
  'FR-PLG13': ['python', 'rust'],
  'FR-PLG14': ['gates'],
}

/**
 * The problems of the record, a table `| Criterion | Language | First test | What was missing |
 * Base | First failing assertion |`: a row whose criterion, language, test, base or assertion does
 * not hold; with `complete`, also each criterion and language without a row.
 */
function recordProblems(
  markdown: string,
  readTest: (path: string) => string | null,
  complete: boolean,
): string[] {
  const problems: string[] = []
  const seen = new Set<string>()
  for (const [index, line] of markdown.split('\n').entries()) {
    const cells = line.startsWith('| FR-') ? line.slice(2, -2).split(' | ') : null
    if (cells === null) continue
    const [criterion = '', language = '', first = '', , commit = '', assertion = ''] = cells
    const where = `${RECORD}:${index + 1}: ${criterion} (${language})`
    if (LANGUAGES[criterion]?.includes(language) !== true) {
      problems.push(`${where}: not a criterion of M23 in a language it names`)
    }
    const path = /^`([^`]+)`/.exec(first)?.[1] ?? ''
    if (readTest(path)?.includes(`${criterion}:`) !== true) {
      problems.push(`${where}: ${path || '(no test)'} does not exist or lacks the criterion`)
    }
    if (!/^`[0-9a-f]{7,40}`$/.test(commit)) problems.push(`${where}: no base commit`)
    if (assertion.trim() === '') problems.push(`${where}: no first failing assertion`)
    seen.add(`${criterion} (${language})`)
  }
  if (complete) {
    for (const [criterion, languages] of Object.entries(LANGUAGES)) {
      for (const language of languages) {
        const key = `${criterion} (${language})`
        if (!seen.has(key)) problems.push(`${RECORD}: no row for ${key}`)
      }
    }
  }
  return problems
}

describe('the M23 red-evidence record', () => {
  it('FR-PLG14: given the red-evidence record, when the evidence test reads it, then each row names a criterion of M23, a test that exists and carries it, its base commit and its first failing assertion, and the record is complete once M23 is in exit; planted rows fail, each named', () => {
    expect(exists(RECORD)).toBe(true)
    expect(Object.keys(LANGUAGES)).toEqual(m23?.ids)
    const readTest = (path: string) => (path !== '' && exists(path) ? read(path) : null)
    const record = read(RECORD)
    expect(record).toContain('\n| FR-PLG0 | gates | ')
    expect(recordProblems(record, readTest, IN_EXIT.test(m23?.status ?? ''))).toEqual([])

    const self = '`scripts/test/m23-evidence.test.ts`'
    const planted = [
      `| FR-PLG0 | gates | ${self} | x | \`00c0de17\` | y |`,
      `| FR-PLG9 | python | ${self} | x | \`HEAD\` |  |`,
      '| FR-PLG3 | python | `no/such.py` | x | `00c0de17` | y |',
    ].join('\n')
    const problems = recordProblems(planted, readTest, true)
    expect(problems.slice(0, 5)).toEqual([
      `${RECORD}:2: FR-PLG9 (python): not a criterion of M23 in a language it names`,
      `${RECORD}:2: FR-PLG9 (python): scripts/test/m23-evidence.test.ts does not exist or lacks the criterion`,
      `${RECORD}:2: FR-PLG9 (python): no base commit`,
      `${RECORD}:2: FR-PLG9 (python): no first failing assertion`,
      `${RECORD}:3: FR-PLG3 (python): no/such.py does not exist or lacks the criterion`,
    ])
    expect(problems).toContain(`${RECORD}: no row for FR-PLG13 (rust)`)
    expect(problems).not.toContain(`${RECORD}: no row for FR-PLG0 (gates)`)
  })
})

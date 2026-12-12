// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The pin, its record and the pin window (ADR 0020 §1), as the gates read them: the pin from
// `conformance/pin.json`, its record from `scripts/test/fixtures/m15-pin-<pin>.json` (with the
// `meta` of `d93b935` in its sibling `.meta.json`, since that record never changes), and the
// window from `conformance/unpinned.json`.
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { layoutOf, type Root, referenceFile } from './layout.ts'
import type { PinMeta, PinRecord } from './pin-record.ts'
import { measureWorkspace, SIZE_TARGETS } from './size.ts'

export const PIN_FILE = 'conformance/pin.json'
export const WINDOW_FILE = 'conformance/unpinned.json'

/** The record of `pin`, by identity. */
export const recordPath = (pin: string) => `scripts/test/fixtures/m15-pin-${pin}.json`
/** The sibling that holds the `meta` of a record written before records had one. */
export const metaPath = (pin: string) => `scripts/test/fixtures/m15-pin-${pin}.meta.json`

/** One reason a covered file may differ from the pin: the task, and the decisions row by date and quoted title. */
export type WindowChange = {
  readonly task: string
  readonly date: string
  readonly decision: string
}
/** The pin window: each covered file that differs from the pin, or is new under `packages/`. */
export type PinWindow = Readonly<Record<string, readonly WindowChange[]>>

/**
 * The window entries a maintainer allowed outside a milestone's own tasks, each file with the
 * one decisions title that allows it: the M15 document scan, lifted when documents could name
 * other frameworks (decisions, 7 Dec, "Maintainer: documents may name other frameworks"), and
 * the M16 and M18 evidence tests, which learnt that entry when `main` was merged into M18 after
 * the pin moved past them (decisions, 7 Dec, "Maintainer: a window entry outside M18"; 8 Dec,
 * "Maintainer: M18 landing: OUTSIDE_MILESTONES extended"), and the Python README test, whose
 * install line became the PyPI name before the first upload (8 Dec, "Maintainer: PyPI package
 * READMEs"), and the AG-UI handler's release rule, its option doc, snapshot and test, which keep a
 * durable resume's claim when it approved a tool call (8 Dec, "Maintainer: AG-UI release option
 * A", `lugos-cua`), and the wave-3 adversarial tests: four new reference test files and the
 * isolation case of the lifecycle contract (8 Dec, "Maintainer: M18 wave-3 adversarial window",
 * `lugos-wzd`), and the reference fixes of one window: a sealed value that is not JSON, Open
 * Responses cache writes with the live-m7 replays and their M13 and M14 evidence rows, and the
 * listable vector contract with its size target (9 Dec, "Maintainer: lugos-t72 reference
 * window", `lugos-t72`), and the Rust README test, whose install line became the crates.io
 * name after the first upload, with the Rust SBOM test, which reads the workspace version that
 * 0.1.1 raised (9 Dec, "Maintainer: crates.io 0.1.1 with semver bounds, README
 * window, yank of 0.1.0", `lugos-6g4`), and the reference fixes of the 11 December review's
 * follow-ups, each file the follow-up that changed it names in `conformance/unpinned.json`,
 * with the M21 and M22 evidence tests, which then accept an entry this map allows as FR-PRO0
 * does (11 Dec, "Maintainer: lugos-9tm reference window", `lugos-9tm`), and the SBOM test of
 * the ports once more, which reads the Python version from `python/core/pyproject.toml` and
 * accepts the pre-release the tree carries between releases (11 Dec, "Maintainer: lugos-9tm.12
 * version window and lugos-9tm.18 Rust testing tripwire", `lugos-9tm.12`), and the wave-2 parity
 * test, whose usage counts rise with the ports of the window's reference tests at its pin move
 * (11 Dec, "Maintainer: lugos-9tm reference window", `lugos-9tm.19`), and the JSON-only runs of
 * the AG-UI handler with the router without Elysia (12 Dec, "Maintainer: lugos-38i, the three
 * service proposals and their reference window", `lugos-966`, `lugos-e8m`), and the planted test of
 * the crate names `check-deps` reads (12 Dec, "Maintainer: M23 Q7's exception replaced by a detector",
 * `lugos-126`), and the edited input and the possible earlier effect that a question about a tool
 * call lost, with the gates that hold the core's hash, its line count and the Rust core's tripwire
 * (12 Dec, "Maintainer: reference window for lugos-hkn and lugos-8d1, Rust core tripwire"), and
 * what a `beforeTool` hook decides at recovery (12 Dec, "Maintainer: lugos-hlq, beforeTool after a
 * crash"), and a tool call whose tool is missing at recovery (12 Dec, "Maintainer: lugos-k8d, a tool
 * missing after a crash"), and what the model reads of a rerun that throws, or of a call whose tool a
 * deployment declared otherwise (12 Dec, "Maintainer: lugos-5is, a wrong word about a possible
 * effect").
 */
export const OUTSIDE_MILESTONES: Readonly<Record<string, string>> = {
  'scripts/test/m15-evidence.test.ts': 'Maintainer: documents may name other frameworks',
  'scripts/test/m16-evidence.test.ts': 'Maintainer: a window entry outside M18',
  'scripts/test/m18-evidence.test.ts': 'Maintainer: a window entry outside M18',
  'scripts/test/readme-languages.test.ts': 'Maintainer: PyPI package READMEs',
  'scripts/test/sbom-ports.test.ts':
    'Maintainer: lugos-9tm.12 version window and lugos-9tm.18 Rust testing tripwire',
  'scripts/test/readme-rust.test.ts':
    'Maintainer: crates.io 0.1.1 with semver bounds, README window, yank of 0.1.0',
  'packages/ag-ui/src/runtime/options.ts': 'Maintainer: AG-UI release option A',
  'packages/ag-ui/test/acceptance/claim-release.test.ts': 'Maintainer: AG-UI release option A',
  'packages/context/test/acceptance/redaction-first-call.test.ts':
    'Maintainer: M18 wave-3 adversarial window',
  'packages/governance/test/acceptance/key-rotation.test.ts':
    'Maintainer: M18 wave-3 adversarial window',
  'packages/models/test/acceptance/cached-model-keys.test.ts':
    'Maintainer: M18 wave-3 adversarial window',
  'packages/models/test/acceptance/prompt-cache-keys.test.ts':
    'Maintainer: M18 wave-3 adversarial window',
  'packages/testing/src/lifecycle-contracts.ts': 'Maintainer: M18 wave-3 adversarial window',
  'packages/governance/src/runtime/encrypted.ts': 'Maintainer: lugos-t72 reference window',
  'packages/governance/test/acceptance/sealed-not-json.test.ts':
    'Maintainer: lugos-t72 reference window',
  'packages/provider-http/src/mapping/responses-stream.ts':
    'Maintainer: lugos-t72 reference window',
  'packages/provider-http/test/acceptance/responses-cache-writes.test.ts':
    'Maintainer: lugos-t72 reference window',
  'packages/provider-http/test/conformance/responses-live-replay.test.ts':
    'Maintainer: lugos-t72 reference window',
  'packages/rag/test/usage/check-a-listable-vector-store-with-the-contract.test.ts':
    'Maintainer: lugos-t72 reference window',
  'packages/testing/src/store-contracts.ts': 'Maintainer: lugos-t72 reference window',
  'packages/testing/test/contracts/listable-vector-port-cases.test.ts':
    'Maintainer: lugos-t72 reference window',
  'scripts/test/m13-evidence.test.ts': 'Maintainer: lugos-t72 reference window',
  'scripts/test/m14-evidence.test.ts':
    'Maintainer: reference window for lugos-hkn and lugos-8d1, Rust core tripwire',
  'packages/mcp/src/runtime/connect.ts': 'Maintainer: lugos-9tm reference window',
  'packages/mcp/test/usage/refuse-a-redirect.test.ts': 'Maintainer: lugos-9tm reference window',
  'api/provider-http.d.ts': 'Maintainer: lugos-9tm reference window',
  'packages/provider-http/src/transport/http.ts': 'Maintainer: lugos-9tm reference window',
  'packages/provider-http/src/transport/provider.ts': 'Maintainer: lugos-9tm reference window',
  'packages/provider-http/src/transport/sse.ts': 'Maintainer: lugos-9tm reference window',
  'packages/provider-http/test/usage/bound-a-model-call-in-time.test.ts':
    'Maintainer: lugos-9tm reference window',
  'packages/testing/src/index.ts': 'Maintainer: lugos-9tm reference window',
  'packages/testing/test/usage/keep-credentials-out-of-cassette-urls.test.ts':
    'Maintainer: lugos-9tm reference window',
  'scripts/test/m21-evidence.test.ts':
    'Maintainer: reference window for lugos-hkn and lugos-8d1, Rust core tripwire',
  'scripts/test/m22-evidence.test.ts': 'Maintainer: lugos-9tm reference window',
  'packages/otel/src/domain/metrics.ts': 'Maintainer: lugos-9tm reference window',
  'packages/otel/src/domain/spans.ts': 'Maintainer: lugos-9tm reference window',
  'packages/otel/test/unit/clock-steps-back.test.ts': 'Maintainer: lugos-9tm reference window',
  'packages/otel/src/runtime/traced.ts': 'Maintainer: lugos-9tm reference window',
  'packages/otel/test/acceptance/adapter-exceptions.test.ts':
    'Maintainer: lugos-9tm reference window',
  'packages/otel/test/acceptance/metrics.test.ts': 'Maintainer: lugos-9tm reference window',
  'packages/otel/test/usage/find-the-failed-model-call-in-spans.test.ts':
    'Maintainer: lugos-9tm reference window',
  'packages/otel/test/acceptance/tool-name-cardinality.test.ts':
    'Maintainer: lugos-9tm reference window',
  'packages/core/test/acceptance/history-budget.test.ts': 'Maintainer: lugos-9tm reference window',
  'scripts/test/conformance/events.test.ts': 'Maintainer: lugos-9tm reference window',
  'api/testing.d.ts': 'Maintainer: lugos-9tm reference window',
  'packages/testing/src/contracts.ts': 'Maintainer: lugos-9tm reference window',
  'packages/testing/src/run-handle-contract.ts': 'Maintainer: lugos-9tm reference window',
  'packages/testing/test/contracts/run-handle-cases.test.ts':
    'Maintainer: lugos-9tm reference window',
  'packages/testing/test/usage/check-an-agent-wrapper-with-the-run-handle-contract.test.ts':
    'Maintainer: lugos-9tm reference window',
  'packages/otel/test/acceptance/run-handle-contract.test.ts':
    'Maintainer: lugos-9tm reference window',
  'packages/governance/test/acceptance/run-handle-contract.test.ts':
    'Maintainer: lugos-9tm reference window',
  'packages/evals/test/acceptance/run-handle-contract.test.ts':
    'Maintainer: lugos-9tm reference window',
  'scripts/test/size.test.ts': 'Maintainer: lugos-9tm reference window',
  'scripts/test/size-languages.test.ts': 'Maintainer: lugos-9tm reference window',
  'scripts/test/m20-evidence.test.ts': 'Maintainer: lugos-9tm reference window',
  'scripts/test/parity-wave2.test.ts': 'Maintainer: lugos-9tm reference window',
  'api/ag-ui.d.ts': 'Maintainer: lugos-38i, the three service proposals and their reference window',
  'api/elysia.d.ts':
    'Maintainer: lugos-38i, the three service proposals and their reference window',
  'packages/ag-ui/src/runtime/handler.ts':
    'Maintainer: lugos-38i, the three service proposals and their reference window',
  'packages/ag-ui/test/acceptance/content-type.test.ts':
    'Maintainer: lugos-38i, the three service proposals and their reference window',
  'packages/elysia/src/index.ts':
    'Maintainer: lugos-38i, the three service proposals and their reference window',
  'packages/elysia/src/router.ts':
    'Maintainer: lugos-38i, the three service proposals and their reference window',
  'packages/elysia/src/runtime/plugin.ts':
    'Maintainer: lugos-38i, the three service proposals and their reference window',
  'packages/elysia/src/runtime/router.ts':
    'Maintainer: lugos-38i, the three service proposals and their reference window',
  'packages/elysia/test/acceptance/router.test.ts':
    'Maintainer: lugos-38i, the three service proposals and their reference window',
  'packages/elysia/test/usage/serve-agents-without-elysia.test.ts':
    'Maintainer: lugos-38i, the three service proposals and their reference window',
  'scripts/test/aliases.test.ts':
    'Maintainer: lugos-38i, the three service proposals and their reference window',
  'packages/core/src/domain/transition.ts':
    'Maintainer: reference window for lugos-hkn and lugos-8d1, Rust core tripwire',
  'packages/hitl/test/acceptance/retried-calls.test.ts':
    'Maintainer: reference window for lugos-hkn and lugos-8d1, Rust core tripwire',
  'packages/hitl/test/acceptance/before-tool-after-crash.test.ts':
    'Maintainer: lugos-hlq, beforeTool after a crash',
  'api/core.d.ts': 'Maintainer: lugos-k8d, a tool missing after a crash',
  'packages/core/src/runtime/loop.ts': 'Maintainer: lugos-k8d, a tool missing after a crash',
  'packages/core/test/unit/early-refusal.test.ts':
    'Maintainer: lugos-k8d, a tool missing after a crash',
  'packages/hitl/test/acceptance/missing-tool.test.ts':
    'Maintainer: lugos-k8d, a tool missing after a crash',
  'packages/hitl/test/acceptance/changed-tool.test.ts':
    'Maintainer: lugos-5is, a wrong word about a possible effect',
  'scripts/test/deps-rust-functions.test.ts':
    "Maintainer: M23 Q7's exception replaced by a detector",
}

/**
 * The files of `OUTSIDE_MILESTONES` that other maintainer's rows opened again before the pin moved:
 * what a `beforeTool` hook decides at recovery (12 Dec, `lugos-hlq`), a tool missing there (12 Dec,
 * `lugos-k8d`), and a wrong word about a possible effect (12 Dec, `lugos-5is`).
 */
const AGAIN = [
  'Maintainer: lugos-hlq, beforeTool after a crash',
  'Maintainer: lugos-k8d, a tool missing after a crash',
  'Maintainer: lugos-5is, a wrong word about a possible effect',
]
const OPENED_AGAIN: Readonly<Record<string, readonly string[]>> = {
  'packages/core/src/domain/transition.ts': AGAIN,
  'scripts/test/m14-evidence.test.ts': AGAIN,
  'packages/core/src/runtime/loop.ts': AGAIN,
  'api/core.d.ts': AGAIN,
}
/** Whether `change` to `id` is one of the entries `OUTSIDE_MILESTONES` allows. */
export const isAllowedOutside = (id: string, change: WindowChange): boolean =>
  OUTSIDE_MILESTONES[id] === change.decision || (OPENED_AGAIN[id] ?? []).includes(change.decision)

const readJson = (root: Root, id: string): unknown =>
  JSON.parse(readFileSync(referenceFile(root, id), 'utf8'))

/** The pin `conformance/pin.json` names. */
export function readPin(root: Root): string {
  const pin = (readJson(root, PIN_FILE) as { commit?: unknown }).commit
  if (typeof pin !== 'string' || pin === '') throw new Error(`${PIN_FILE}: no commit`)
  return pin
}

/** The record of `pin`, with its `meta`; throws naming the file when it is missing. */
export function readPinRecord(root: Root, pin: string): PinRecord {
  const path = recordPath(pin)
  if (!existsSync(referenceFile(root, path))) {
    throw new Error(`${path}: the record of the pin ${pin} is missing`)
  }
  const record = readJson(root, path) as {
    commit: string
    files: Record<string, string>
    meta?: PinMeta
  }
  const meta =
    record.meta ??
    (existsSync(referenceFile(root, metaPath(pin)))
      ? (readJson(root, metaPath(pin)) as { meta: PinMeta }).meta
      : undefined)
  if (meta === undefined) throw new Error(`${path}: no meta, and no ${metaPath(pin)}`)
  return { commit: record.commit, files: record.files, meta }
}

/** The pin window; an absent file is an empty window. */
export function readWindow(root: Root): PinWindow {
  if (!existsSync(referenceFile(root, WINDOW_FILE))) return {}
  return (readJson(root, WINDOW_FILE) as { files: PinWindow }).files
}

/** Every file under the identity `directory` of the TypeScript tree, as identities. */
function filesUnder(directory: string, base: string): string[] {
  const at = join(base, directory)
  if (!existsSync(at)) return []
  return readdirSync(at, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => `${directory}/${join(entry.parentPath, entry.name).slice(at.length + 1)}`)
}

/**
 * The identities a record covers in the working tree (ADR 0018 §1 and §8): every file under
 * `packages/*\/src` and `packages/*\/test`, every `api/*.d.ts`, every `*.test.ts` under
 * `scripts/test/` and `examples/`, and every file under `scripts/test/fixtures/`.
 */
export function coveredIdentities(root: Root): string[] {
  const { repository, typescript } = layoutOf(root)
  const packages = existsSync(join(typescript, 'packages'))
    ? readdirSync(join(typescript, 'packages'), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
    : []
  const ids = [
    ...packages.flatMap((name) => [
      ...filesUnder(`packages/${name}/src`, typescript),
      ...filesUnder(`packages/${name}/test`, typescript),
    ]),
    ...(existsSync(join(typescript, 'api'))
      ? readdirSync(join(typescript, 'api'))
          .filter((name) => name.endsWith('.d.ts'))
          .map((name) => `api/${name}`)
      : []),
    ...filesUnder('examples', typescript).filter((id) => id.endsWith('.test.ts')),
    ...filesUnder('scripts/test', repository).filter(
      (id) => id.endsWith('.test.ts') || id.startsWith('scripts/test/fixtures/'),
    ),
  ]
  return [...new Set(ids)].sort()
}

/** What `checkReference` may replace, so that a test can plant a case. */
export type ReferenceOptions = {
  readonly targets?: Readonly<Record<string, number>>
  readonly window?: PinWindow
}

/** The suites of FR-RES0, FR-CTX0 and FR-GOV0, each with its evidence test and its fixture. */
const EARLIER_SUITES = [
  ['scripts/test/m12-evidence.test.ts', 'm12-suite-5769429'],
  ['scripts/test/m13-evidence.test.ts', 'm13-suite-5fedb32'],
  ['scripts/test/m14-evidence.test.ts', 'm14-suite-badfabc'],
] as const

const DECISIONS_FILE = 'docs/context/decisions.md'

/** Whether `docs/context/decisions.md` has a row of `date` whose bold title holds `title`. */
function hasDecision(decisions: string, date: string, title: string): boolean {
  return decisions.split('\n').some((line) => {
    const cells = line.split(' | ')
    const bold = /\*\*(.+?)\*\*/.exec(cells[1] ?? '')?.[1] ?? ''
    return cells[0] === `| ${date}` && bold.includes(title)
  })
}

/** The paths of the `AMENDED` and `ADDED_ONLY` tables of an evidence test's source. */
function amendmentRows(source: string): Set<string> {
  const rows = new Set<string>()
  for (const table of source.matchAll(/const (?:AMENDED|ADDED_ONLY)[^=]*= \{\n([\s\S]*?)\n\}/g)) {
    for (const row of (table[1] ?? '').matchAll(/^\s*'([^']+)':/gm)) rows.add(row[1] ?? '')
  }
  return rows
}

const hashOf = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')

/**
 * FR-LANG0 (ADR 0020 §1): the problems of the tree against the pin record and the pin window,
 * each naming the file and the rule. Every covered file equals its hash in the record unless the
 * window lists it; the files that differ or are new under `packages/` (or new API snapshots) are
 * exactly the window's; each window entry cites an existing decisions row, and a listed file an
 * earlier suite holds has its row in that suite's evidence test; each package holding a listed
 * file is within its size target, and every other package measures what the record says.
 */
export async function checkReference(
  root: Root,
  options: ReferenceOptions = {},
): Promise<string[]> {
  const pin = readPin(root)
  const record = readPinRecord(root, pin)
  const window = options.window ?? readWindow(root)
  const listed = new Set(Object.keys(window))
  const problems: string[] = []
  const differing = new Set<string>()
  for (const [id, hash] of Object.entries(record.files)) {
    const file = referenceFile(root, id)
    if (!existsSync(file) || hashOf(file) !== hash) {
      differing.add(id)
      if (!listed.has(id)) {
        problems.push(
          `${id}: differs from the pin record ${pin}, and ${WINDOW_FILE} does not list it`,
        )
      }
    } else if (listed.has(id)) {
      problems.push(`${id}: listed in ${WINDOW_FILE}, but equal to the pin record ${pin}`)
    }
  }
  for (const id of coveredIdentities(root)) {
    if (id in record.files || !/^(?:packages\/|api\/[^/]+\.d\.ts$)/.test(id)) continue
    differing.add(id)
    if (!listed.has(id)) {
      const where = id.startsWith('api/') ? 'a new API snapshot' : 'new under packages/'
      problems.push(`${id}: ${where}, and ${WINDOW_FILE} does not list it`)
    }
  }
  for (const id of listed) {
    if (!(id in record.files) && !differing.has(id)) {
      problems.push(
        `${id}: listed in ${WINDOW_FILE}, but neither covered by the pin record ${pin} nor new under packages/`,
      )
    }
  }

  const decisions = readFileSync(referenceFile(root, DECISIONS_FILE), 'utf8')
  for (const [id, changes] of Object.entries(window)) {
    if (changes.length === 0)
      problems.push(`${id}: listed in ${WINDOW_FILE} with no task and decision`)
    for (const { date, decision } of changes) {
      if (!hasDecision(decisions, date, decision)) {
        problems.push(
          `${id}: ${WINDOW_FILE} cites decisions, ${date}, "${decision}", which ${DECISIONS_FILE} does not have`,
        )
      }
    }
  }
  for (const [evidence, suite] of EARLIER_SUITES) {
    const fixture = referenceFile(root, `scripts/test/fixtures/${suite}.json`)
    if (!existsSync(fixture)) continue
    const held = Object.keys((JSON.parse(readFileSync(fixture, 'utf8')) as { files: object }).files)
    const rows = amendmentRows(readFileSync(referenceFile(root, evidence), 'utf8'))
    for (const id of held.filter((path) => listed.has(path) && differing.has(path))) {
      if (!rows.has(id)) {
        problems.push(
          `${id}: listed in ${WINDOW_FILE}, but ${evidence} has no AMENDED row for it, though its suite ${suite} holds it`,
        )
      }
    }
  }

  const holding = new Set([...listed].flatMap((id) => /^packages\/([^/]+)\//.exec(id)?.[1] ?? []))
  const sizes = await measureWorkspace(root, options.targets ?? SIZE_TARGETS)
  for (const { directory, lines, target } of sizes) {
    const recorded = record.meta.sizes[directory]
    if (holding.has(directory)) {
      if (target === null || lines > target) {
        problems.push(
          `packages/${directory}: ${lines} non-test lines, above its size target of ${target} (it holds a file the pin window lists)`,
        )
      }
    } else if (recorded?.[0] !== lines || recorded[1] !== target) {
      problems.push(
        `packages/${directory}: ${lines} non-test lines and target ${target}, but the pin record ${pin} has ${recorded?.[0]} and ${recorded?.[1]}`,
      )
    }
  }
  for (const directory of Object.keys(record.meta.sizes)) {
    if (!sizes.some((size) => size.directory === directory)) {
      problems.push(`packages/${directory}: in the pin record ${pin}, but not measured`)
    }
  }
  const core = sizes.find((size) => size.directory === 'core')?.lines
  if (!holding.has('core') && core !== undefined && core !== record.meta.coreLines) {
    problems.push(
      `packages/core: ${core} non-test lines, but the pin record ${pin} has ${record.meta.coreLines}`,
    )
  }
  return problems
}

/** Every file under the repository directory `directory`, relative to the repository. */
function repositoryFiles(repository: string, directory: string): string[] {
  const at = join(repository, directory)
  if (!existsSync(at)) return []
  return readdirSync(at, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(repository.length + 1))
    .sort()
}

/**
 * FR-FU2 (ADR 0020 §1): the files that disagree with `conformance/pin.json` on the pin, each
 * named: `PIN` in `scripts/conformance/fixtures.ts`, the spec suite's header, every fixture
 * header under `conformance/fixtures/` (at least one), and the record of the pin, which must
 * exist and name it.
 */
export function checkPinAgreement(root: Root): string[] {
  const { repository } = layoutOf(root)
  const pin = readPin(root)
  const problems: string[] = []
  const names = (file: string, named: readonly string[]) => {
    for (const other of new Set(named)) {
      if (other !== pin)
        problems.push(`${file}: names the pin ${other}, but ${PIN_FILE} names ${pin}`)
    }
  }
  const text = (file: string) => readFileSync(join(repository, file), 'utf8')
  const constant = /^export const PIN = '([^']*)'/m.exec(text('scripts/conformance/fixtures.ts'))
  names('scripts/conformance/fixtures.ts', [constant?.[1] ?? '(none)'])
  const suite = JSON.parse(text('conformance/spec-suite.json')) as { pin?: unknown }
  names('conformance/spec-suite.json', [String(suite.pin)])
  let headers = 0
  for (const file of repositoryFiles(repository, 'conformance/fixtures')) {
    const named = [...text(file).matchAll(/"pin": ?"([^"]*)"/g)].map((match) => match[1] ?? '')
    headers += named.length
    names(file, named)
  }
  if (headers === 0) problems.push(`conformance/fixtures: no fixture header names a pin`)
  try {
    const record = readPinRecord(root, pin)
    if (record.commit !== pin) {
      problems.push(`${recordPath(pin)}: names the commit ${record.commit}, not the pin ${pin}`)
    }
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error))
  }
  return problems
}

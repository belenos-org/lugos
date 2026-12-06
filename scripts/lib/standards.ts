// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The standards conformance table check (ADR 0013, section 4; FR-STD1, FR-STD2): every row of
// docs/standards.md is one the check knows, every evidence path exists, and every pinned version
// equals the value read from the text of its source. Production code is read, never imported.
import { readdir, readFile, stat } from 'node:fs/promises'
import { type Root, referenceFile } from './layout.ts'

export type StandardsRow = {
  readonly standard: string
  readonly version: string
  readonly role: string
  readonly covered: string
  readonly notCovered: string
  readonly evidence: readonly string[]
  readonly strength: string
  readonly line: number
}
export type CheckResult = { exitCode: number; out: readonly string[]; err: readonly string[] }

/** Where a pinned version lives, and how to read it from that file's text (or folder's names). */
type Source = {
  readonly path: string
  readonly what: string
  readonly read: (root: Root) => Promise<string | undefined>
}

const TABLE_PATH = 'docs/standards.md'
const COLUMNS = [
  'Standard',
  'Version',
  'Role',
  'Covered',
  'Not covered',
  'Evidence',
  'Strength of evidence',
] as const

/** The words a Strength of evidence cell must use at least once (the document's legend). */
const STRENGTHS = [
  'ported from an official suite',
  'official oracle',
  'vendored schema excerpt',
  'recorded cassettes',
  'hand-written cassettes',
  'hand-written tests',
  'none',
] as const

async function text(root: Root, path: string): Promise<string | undefined> {
  try {
    return await readFile(referenceFile(root, path), 'utf8')
  } catch {
    return undefined
  }
}

/** Reads the first group of `pattern` in the file at `path`. */
const matching =
  (path: string, pattern: RegExp) =>
  async (root: Root): Promise<string | undefined> =>
    pattern.exec((await text(root, path)) ?? '')?.[1]

/** Reads the range of `name` among the dependencies of the manifest at `path`. */
const dependency =
  (path: string, name: string) =>
  async (root: Root): Promise<string | undefined> => {
    try {
      const manifest: unknown = JSON.parse((await text(root, path)) ?? '')
      if (typeof manifest !== 'object' || manifest === null) return undefined
      for (const field of ['dependencies', 'peerDependencies', 'devDependencies']) {
        const ranges: unknown = Reflect.get(manifest, field)
        if (typeof ranges !== 'object' || ranges === null) continue
        const range: unknown = Reflect.get(ranges, name)
        if (typeof range === 'string') return range
      }
      return undefined
    } catch {
      return undefined
    }
  }

/** Reads the first version-shaped literal after the `A2A-Version` header the test asserts. */
const a2aVersion =
  (path: string) =>
  async (root: Root): Promise<string | undefined> => {
    const source = (await text(root, path)) ?? ''
    const at = source.indexOf(".get('A2A-Version')")
    if (at === -1) return undefined
    return /'(\d+(?:\.\d+)+)'/.exec(source.slice(at + ".get('A2A-Version')".length))?.[1]
  }

/** Reads the version in the name of the only `open-responses-<version>` fixture folder. */
const fixtureFolder =
  (path: string, prefix: string) =>
  async (root: Root): Promise<string | undefined> => {
    try {
      const names = (await readdir(referenceFile(root, path), { withFileTypes: true }))
        .filter((entry) => entry.isDirectory() && entry.name.startsWith(prefix))
        .map((entry) => entry.name.slice(prefix.length))
      return names.length === 1 ? names[0] : undefined
    } catch {
      return undefined
    }
  }

/**
 * The rows the table must hold, in the order of ADR 0013, section 4, each with the source of its
 * pinned version when the code or the fixtures pin one (FR-STD1).
 */
const ROWS: readonly { readonly standard: string; readonly source?: Source }[] = [
  {
    standard: 'MCP',
    source: {
      path: 'packages/mcp/src/runtime/connect.ts',
      what: 'VERSION',
      read: matching('packages/mcp/src/runtime/connect.ts', /\bconst VERSION = '([^']+)'/),
    },
  },
  {
    standard: 'A2A',
    source: {
      path: 'packages/a2a/test/conformance/versions.test.ts',
      what: 'the asserted A2A-Version',
      read: a2aVersion('packages/a2a/test/conformance/versions.test.ts'),
    },
  },
  {
    standard: 'AG-UI',
    source: {
      path: 'packages/ag-ui/package.json',
      what: 'the @ag-ui/core range',
      read: dependency('packages/ag-ui/package.json', '@ag-ui/core'),
    },
  },
  {
    standard: 'A2UI',
    source: {
      path: 'packages/a2ui/src/domain/common-types.ts',
      what: 'the message version',
      read: matching(
        'packages/a2ui/src/domain/common-types.ts',
        /\bversion: \{ const: '([^']+)' \}/,
      ),
    },
  },
  {
    standard: 'OpenTelemetry GenAI semantic conventions',
    source: {
      path: 'packages/otel/src/domain/spans.ts',
      what: 'GEN_AI_SEMCONV',
      read: matching('packages/otel/src/domain/spans.ts', /\bGEN_AI_SEMCONV = '([^']+)'/),
    },
  },
  {
    standard: 'Open Responses',
    source: {
      path: 'packages/provider-http/test/fixtures/',
      what: 'the open-responses-<version> fixture folder',
      read: fixtureFolder('packages/provider-http/test/fixtures', 'open-responses-'),
    },
  },
  {
    standard: 'Messages API',
    source: {
      path: 'packages/provider-http/src/mapping/messages-request.ts',
      what: 'MESSAGES_VERSION',
      read: matching(
        'packages/provider-http/src/mapping/messages-request.ts',
        /\bMESSAGES_VERSION = '([^']+)'/,
      ),
    },
  },
  { standard: 'Chat Completions, embeddings and transcription' },
  {
    standard: 'Standard Schema',
    source: {
      path: 'packages/core/package.json',
      what: 'the @standard-schema/spec range',
      read: dependency('packages/core/package.json', '@standard-schema/spec'),
    },
  },
  {
    standard: 'JSON Schema',
    source: {
      path: 'packages/tools/src/domain/schema.ts',
      what: 'the draft target',
      read: matching('packages/tools/src/domain/schema.ts', /\btarget: 'draft-([^']+)'/),
    },
  },
  { standard: 'Server-sent events' },
  { standard: 'AGENTS.md' },
  { standard: 'Agent Skills' },
]

/** Splits a table line into its cells, on pipes that are not escaped. */
function cells(line: string): string[] {
  const inner = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return inner.split(/(?<!\\)\|/).map((cell) => cell.trim())
}

/** The values of the code spans of a cell. */
function codeSpans(cell: string): string[] {
  return [...cell.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? '')
}

/** A Standard cell without its links and emphasis. */
function plain(cell: string): string {
  return cell
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*+/g, '')
    .trim()
}

/** Reads the conformance table: the first table whose header row is the seven columns. */
export function parseStandards(markdown: string): {
  rows: readonly StandardsRow[]
  errors: readonly string[]
} {
  const lines = markdown.split('\n')
  const header = lines.findIndex(
    (line) => line.trimStart().startsWith('|') && cells(line).join('|') === COLUMNS.join('|'),
  )
  if (header === -1) {
    return {
      rows: [],
      errors: [`${TABLE_PATH} has no table with the columns ${COLUMNS.join(', ')}`],
    }
  }
  const rows: StandardsRow[] = []
  const errors: string[] = []
  for (let index = header + 2; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (!line.trimStart().startsWith('|')) break
    const found = cells(line)
    const standard = plain(found[0] ?? '')
    if (found.length !== COLUMNS.length) {
      errors.push(
        `row "${standard}" (line ${index + 1}) has ${found.length} cells, not ${COLUMNS.length}`,
      )
      continue
    }
    const [, version, role, covered, notCovered, evidence, strength] = found
    rows.push({
      standard,
      version: version ?? '',
      role: role ?? '',
      covered: covered ?? '',
      notCovered: notCovered ?? '',
      evidence: codeSpans(evidence ?? ''),
      strength: strength ?? '',
      line: index + 1,
    })
  }
  return { rows, errors }
}

/** The pinned value of every row that has a source, read from the source's text. */
export async function readPinned(root: Root): Promise<ReadonlyMap<string, string | undefined>> {
  const pinned = new Map<string, string | undefined>()
  for (const { standard, source } of ROWS) {
    if (source !== undefined) pinned.set(standard, await source.read(root))
  }
  return pinned
}

async function exists(root: Root, path: string): Promise<boolean> {
  try {
    await stat(referenceFile(root, path))
    return true
  } catch {
    return false
  }
}

/** Every difference between the table `markdown` and the repository at `root`, one per line. */
export async function checkStandards(root: Root, markdown: string): Promise<string[]> {
  const { rows, errors } = parseStandards(markdown)
  if (rows.length === 0 && errors.length > 0) return [...errors]
  const violations = [...errors]
  const known = new Map(ROWS.map((row) => [row.standard, row.source]))
  const pinned = await readPinned(root)
  const seen = new Set<string>()
  for (const row of rows) {
    const name = `row "${row.standard}" (${TABLE_PATH}:${row.line})`
    if (!known.has(row.standard)) {
      violations.push(
        `${name} is not a standard the check knows; add it to scripts/lib/standards.ts`,
      )
      continue
    }
    if (seen.has(row.standard)) {
      violations.push(`${name} appears more than once`)
      continue
    }
    seen.add(row.standard)
    const filled: readonly [string, string][] = [
      ['Version', row.version],
      ['Role', row.role],
      ['Covered', row.covered],
      ['Not covered', row.notCovered],
      ['Strength of evidence', row.strength],
    ]
    for (const [column, cell] of filled) {
      if (cell === '') violations.push(`${name}: the ${column} cell is empty`)
    }
    if (
      row.strength !== '' &&
      !STRENGTHS.some((word) => row.strength.toLowerCase().includes(word))
    ) {
      violations.push(
        `${name}: the strength "${row.strength}" uses none of: ${STRENGTHS.join(', ')}`,
      )
    }
    if (row.evidence.length === 0) {
      violations.push(`${name}: the Evidence cell names no path in backticks`)
    }
    for (const path of row.evidence) {
      if (!(await exists(root, path))) {
        violations.push(`${name}: the evidence path ${path} does not exist`)
      }
    }
    const source = known.get(row.standard)
    if (source === undefined) continue
    const value = pinned.get(row.standard)
    const stated = codeSpans(row.version)[0]
    if (value === undefined) {
      violations.push(`${name}: cannot read ${source.what} from ${source.path}`)
    } else if (stated === undefined) {
      violations.push(
        `${name}: the Version cell has no pinned value in backticks; ${source.path} pins ${value}`,
      )
    } else if (stated !== value) {
      violations.push(
        `${name}: the version ${stated} differs from ${value}, ${source.what} in ${source.path}`,
      )
    }
  }
  for (const { standard } of ROWS) {
    if (!seen.has(standard)) {
      violations.push(`row "${standard}" is missing from ${TABLE_PATH}`)
    }
  }
  return violations
}

/** Runs the whole check on a repository: reads docs/standards.md and every source. */
export async function runStandardsCheck(root: Root): Promise<CheckResult> {
  const markdown = await text(root, TABLE_PATH)
  if (markdown === undefined) {
    return { exitCode: 1, out: [], err: [`standards: ${TABLE_PATH} is missing`] }
  }
  const violations = await checkStandards(root, markdown)
  const rows = parseStandards(markdown).rows.length
  return {
    exitCode: violations.length === 0 ? 0 : 1,
    out: [`standards: ${rows} row(s), ${violations.length} violation(s)`],
    err: violations.map((violation) => `standards: ${violation}`),
  }
}

// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-STD1 and FR-STD2: docs/standards.md has one row per standard of ADR 0013, section 4, each
// pinned version equals the value read from its source, and every planted drift fails the check
// naming the row and the difference.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { checkStandards, parseStandards, readPinned, runStandardsCheck } from '../lib/standards.ts'

const REPOSITORY = fileURLToPath(new URL('../..', import.meta.url))
const TABLE = readFileSync(join(REPOSITORY, 'docs/standards.md'), 'utf8')

/** The rows ADR 0013, section 4 asks for, written here independently of the check's own list. */
const STANDARDS = [
  'MCP',
  'A2A',
  'AG-UI',
  'A2UI',
  'OpenTelemetry GenAI semantic conventions',
  'Open Responses',
  'Messages API',
  'Chat Completions, embeddings and transcription',
  'Standard Schema',
  'JSON Schema',
  'Server-sent events',
  'AGENTS.md',
  'Agent Skills',
]

/** The rows whose version is pinned in the code or the fixtures (FR-STD1). */
const PINNED = [
  'MCP',
  'A2A',
  'AG-UI',
  'A2UI',
  'OpenTelemetry GenAI semantic conventions',
  'Open Responses',
  'Messages API',
  'Standard Schema',
  'JSON Schema',
]

const HEADER = [
  '| Standard | Version | Role | Covered | Not covered | Evidence | Strength of evidence |',
  '|---|---|---|---|---|---|---|',
]

/** The first code span of a cell, the pinned value of a Version cell. */
const firstCode = (cell: string): string | undefined => /`([^`]+)`/.exec(cell)?.[1]

/** The line of the table whose first cell is `standard`. */
const rowLine = (table: string, standard: string): string => {
  const line = table.split('\n').find((text) => text.startsWith(`| ${standard} |`))
  if (line === undefined) throw new Error(`no row ${standard} in the table`)
  return line
}

let root = ''
afterEach(() => {
  if (root !== '') rmSync(root, { recursive: true, force: true })
  root = ''
})

/** A scratch repository holding the eight pinned sources with made-up values, and an evidence file. */
function scratch(overrides: Readonly<Record<string, string>> = {}): string {
  root = mkdtempSync(join(tmpdir(), 'lugos-standards-'))
  const files: Record<string, string> = {
    'packages/otel/src/domain/spans.ts': "export const GEN_AI_SEMCONV = 'v9.9.9'\n",
    'packages/mcp/src/runtime/connect.ts': "const VERSION = '2099-01-01'\n",
    'packages/a2a/test/conformance/versions.test.ts': [
      "expect(wire.requests.map((recorded) => recorded.headers.get('A2A-Version'))).toEqual(",
      "  wire.requests.map(() => '9.9'),",
      ')',
      '',
    ].join('\n'),
    'packages/ag-ui/package.json': JSON.stringify({ dependencies: { '@ag-ui/core': '9.9.9' } }),
    'packages/a2ui/src/domain/common-types.ts':
      "const message = closed({ version: { const: '9.0' }, createSurface: create })\n",
    'packages/provider-http/test/fixtures/open-responses-2099-02-02/SOURCE.md': '# Source\n',
    'packages/provider-http/src/mapping/messages-request.ts':
      "export const MESSAGES_VERSION = '2099-03-03'\n",
    'packages/core/package.json': JSON.stringify({
      dependencies: { '@standard-schema/spec': '9.1.0' },
    }),
    'packages/tools/src/domain/schema.ts':
      "const schema = input['~standard'].jsonSchema.input({ target: 'draft-2099-04' })\n",
    'evidence.test.ts': '// evidence\n',
    ...overrides,
  }
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  return root
}

const SCRATCH_VERSIONS: Readonly<Record<string, string>> = {
  MCP: '2099-01-01',
  A2A: '9.9',
  'AG-UI': '9.9.9',
  A2UI: '9.0',
  'OpenTelemetry GenAI semantic conventions': 'v9.9.9',
  'Open Responses': '2099-02-02',
  'Messages API': '2099-03-03',
  'Standard Schema': '9.1.0',
  'JSON Schema': '2099-04',
}

/** A table for the scratch repository: every row of STANDARDS, with `edit` applied to each. */
function scratchTable(edit: (row: string[]) => string[] = (row) => row): string {
  const rows = STANDARDS.map((standard) => {
    const pinned = SCRATCH_VERSIONS[standard]
    const version = pinned === undefined ? 'none' : `\`${pinned}\``
    const cells = [
      standard,
      version,
      'a role',
      'some parts',
      'other parts',
      '`evidence.test.ts`',
      'hand-written tests',
    ]
    return `| ${edit(cells).join(' | ')} |`
  })
  return ['# Standards', '', ...HEADER, ...rows, ''].join('\n')
}

describe('FR-STD1 the conformance table', () => {
  it('FR-STD1: given docs/standards.md and the code at the candidate, when the table is read, then it has one row per standard of ADR 0013 section 4, each with a version, a role, parts covered and not covered and an evidence path that exists, and each pinned version equals the value read from its source', async () => {
    const { rows, errors } = parseStandards(TABLE)
    expect(errors).toEqual([])
    expect(rows.map((row) => row.standard).sort()).toEqual([...STANDARDS].sort())
    for (const row of rows) {
      for (const cell of [row.version, row.role, row.covered, row.notCovered, row.strength]) {
        expect(cell.trim(), row.standard).not.toBe('')
      }
      expect(row.evidence.length, row.standard).toBeGreaterThan(0)
    }

    const pinned = await readPinned(REPOSITORY)
    expect([...pinned.keys()].sort()).toEqual([...PINNED].sort())
    for (const standard of PINNED) {
      const value = pinned.get(standard)
      expect(value, standard).toBeTypeOf('string')
      const row = rows.find((candidate) => candidate.standard === standard)
      expect(firstCode(row?.version ?? ''), standard).toBe(value)
    }

    expect(await checkStandards(REPOSITORY, TABLE)).toEqual([])
    const result = await runStandardsCheck(REPOSITORY)
    expect(result.err).toEqual([])
    expect(result.exitCode).toBe(0)
  })

  it('FR-STD1: given a repository whose sources pin other values, when the pinned values are read, then each comes from its source text, and a changed source fails the check naming the row, both values and the source', async () => {
    const repository = scratch()
    expect(Object.fromEntries(await readPinned(repository))).toEqual(SCRATCH_VERSIONS)
    expect(await checkStandards(repository, scratchTable())).toEqual([])

    writeFileSync(
      join(repository, 'packages/provider-http/src/mapping/messages-request.ts'),
      "export const MESSAGES_VERSION = '2099-03-04'\n",
    )
    const violations = await checkStandards(repository, scratchTable())
    expect(violations).toHaveLength(1)
    expect(violations[0]).toContain('row "Messages API"')
    expect(violations[0]).toContain('2099-03-03')
    expect(violations[0]).toContain('2099-03-04')
    expect(violations[0]).toContain('packages/provider-http/src/mapping/messages-request.ts')
  })
})

describe('FR-STD2 planted drifts', () => {
  it('FR-STD2: given the table with a version changed, an evidence path renamed, or a row removed, one at a time, when the check runs, then it fails naming the row and the difference', async () => {
    const mcp = rowLine(TABLE, 'MCP')
    const version = firstCode(mcp.split('|')[2] ?? '') ?? ''
    expect(version).not.toBe('')
    const changedVersion = TABLE.replace(mcp, mcp.replace(`\`${version}\``, '`2000-01-01`'))
    const versionDrift = await checkStandards(REPOSITORY, changedVersion)
    expect(versionDrift).toHaveLength(1)
    expect(versionDrift[0]).toContain('row "MCP"')
    expect(versionDrift[0]).toContain('2000-01-01')
    expect(versionDrift[0]).toContain(version)

    const path = 'packages/mcp/test/conformance/tools-call.test.ts'
    expect(mcp).toContain(`\`${path}\``)
    const renamed = TABLE.replace(mcp, mcp.replace(path, `${path}.renamed`))
    const pathDrift = await checkStandards(REPOSITORY, renamed)
    expect(pathDrift).toHaveLength(1)
    expect(pathDrift[0]).toContain('row "MCP"')
    expect(pathDrift[0]).toContain(`${path}.renamed`)

    const removed = TABLE.replace(`${rowLine(TABLE, 'Open Responses')}\n`, '')
    const rowDrift = await checkStandards(REPOSITORY, removed)
    expect(rowDrift).toHaveLength(1)
    expect(rowDrift[0]).toContain('row "Open Responses"')
    expect(rowDrift[0]).toContain('missing')

    expect((await runStandardsCheck(REPOSITORY)).exitCode).toBe(0)
  })

  it('names an unexpected row, a duplicated row, an empty cell, a pinned version without a code span, an unknown strength, no evidence path, no table and a source it cannot read', async () => {
    const repository = scratch()
    const extra = `${scratchTable().trimEnd()}\n| Something else | \`1\` | r | c | n | \`evidence.test.ts\` | none |\n`
    expect(await checkStandards(repository, extra)).toEqual([
      expect.stringContaining('row "Something else"'),
    ])
    const twice = `${scratchTable().trimEnd()}\n${rowLine(scratchTable(), 'A2UI')}\n`
    expect(await checkStandards(repository, twice)).toEqual([
      expect.stringMatching(/row "A2UI".*more than once/),
    ])
    const empty = scratchTable((row) =>
      row[0] === 'AG-UI' ? [...row.slice(0, 2), ' ', ...row.slice(3)] : row,
    )
    expect(await checkStandards(repository, empty)).toEqual([
      expect.stringMatching(/row "AG-UI".*Role/),
    ])
    const bare = scratchTable((row) =>
      row[0] === 'A2A' ? [row[0] ?? '', '9.9', ...row.slice(2)] : row,
    )
    expect(await checkStandards(repository, bare)).toEqual([
      expect.stringMatching(/row "A2A".*Version/),
    ])
    const strength = scratchTable((row) =>
      row[0] === 'JSON Schema' ? [...row.slice(0, 6), 'trust me'] : row,
    )
    expect(await checkStandards(repository, strength)).toEqual([
      expect.stringMatching(/row "JSON Schema".*trust me/),
    ])
    const noEvidence = scratchTable((row) =>
      row[0] === 'Agent Skills' ? [...row.slice(0, 5), 'none', row[6] ?? ''] : row,
    )
    expect(await checkStandards(repository, noEvidence)).toEqual([
      expect.stringMatching(/row "Agent Skills".*Evidence/),
    ])
    expect(await checkStandards(repository, '# Standards\n\nNo table.\n')).toEqual([
      expect.stringContaining('Strength of evidence'),
    ])

    rmSync(join(repository, 'packages/a2ui/src/domain/common-types.ts'))
    expect(await checkStandards(repository, scratchTable())).toEqual([
      expect.stringMatching(/row "A2UI".*packages\/a2ui\/src\/domain\/common-types\.ts/),
    ])
  })
})

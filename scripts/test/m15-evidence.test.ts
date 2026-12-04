// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The evidence of M15 (plan.md) that no other test carries:
// - FR-LANG0: the reference does not change. The fixture holds the SHA-256 at the pin `d93b935` of
//   every file under `packages/*/src` and `packages/*/test`, of every `api/*.d.ts`, of every
//   `*.test.ts` file under `scripts/test/` and `examples/`, and of every file under
//   `scripts/test/fixtures/`, captured once from git (ADR 0018, sections 1 and 8).
// - FR-LANG41 (the glossary part, T2): the glossary has the rows ADR 0018's consequences list and
//   the reworded Oracle row.
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { measureWorkspace, SIZE_TARGETS } from '../lib/size.ts'

const root = join(import.meta.dirname, '../..')
const read = (path: string) => readFileSync(join(root, path))
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

type PinFixture = { commit: string; files: Record<string, string> }
const PIN_FIXTURE = 'scripts/test/fixtures/m15-pin-d93b935.json'
const fixture: PinFixture = JSON.parse(read(PIN_FIXTURE).toString('utf8'))

/** Every file under `directory`, relative to the repository root. */
function filesUnder(directory: string): string[] {
  return readdirSync(join(root, directory), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1))
}

/** The reference's files under `packages/*\/src` and `packages/*\/test` in the working tree. */
function referenceFiles(): string[] {
  const packages = readdirSync(join(root, 'packages'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
  return packages.flatMap((name) =>
    ['src', 'test']
      .map((part) => `packages/${name}/${part}`)
      .filter((directory) => existsSync(join(root, directory)))
      .flatMap(filesUnder),
  )
}

/** The sizes and targets `bun run size` gave at the pin, by package directory. */
const PIN_SIZES: Record<string, readonly [lines: number, target: number]> = {
  a2a: [317, 350],
  a2ui: [400, 400],
  'ag-ui': [572, 600],
  context: [174, 350],
  core: [2201, 2300],
  elysia: [325, 400],
  evals: [1420, 1500],
  governance: [1023, 1100],
  hitl: [1238, 1300],
  mcp: [383, 400],
  models: [287, 400],
  otel: [643, 650],
  'provider-http': [1605, 1650],
  rag: [446, 900],
  testing: [2214, 2300],
  tools: [500, 600],
}

/** The glossary's rows, by their bold term. */
function glossaryRows(): Map<string, string> {
  const rows = new Map<string, string>()
  for (const line of read('docs/context/glossary.md').toString('utf8').split('\n')) {
    const match = line.match(/^\| \*\*(.+?)\*\* \|/)
    if (match?.[1]) rows.set(match[1], line)
  }
  return rows
}

describe('M15 evidence', () => {
  it('FR-LANG0: given a fixture of the SHA-256 at d93b935 of every file under packages/*/src and packages/*/test, of every api/*.d.ts, of every existing *.test.ts file under scripts/test/ and examples/, and of every file under scripts/test/fixtures/, when scripts/test/m15-evidence.test.ts runs, then every hash is unchanged, no listed file was added or removed under packages/, and measureWorkspace and SIZE_TARGETS give exactly the reference sizes and targets at the pin', async () => {
    expect(fixture.commit).toBe('d93b935')
    const paths = Object.keys(fixture.files)
    expect(paths.filter((path) => path.startsWith('api/')).length).toBe(16)
    expect(paths.filter((path) => path.startsWith('scripts/test/fixtures/')).length).toBe(4)
    expect(paths.length).toBeGreaterThan(700)

    const missing = paths.filter((path) => !existsSync(join(root, path)))
    expect(missing).toEqual([])
    const changed = paths.filter((path) => sha256(read(path)) !== fixture.files[path])
    expect(changed).toEqual([])

    const listed = paths.filter((path) => path.startsWith('packages/')).sort()
    expect(referenceFiles().sort()).toEqual(listed)
    const snapshots = readdirSync(join(root, 'api'))
      .filter((name) => name.endsWith('.d.ts'))
      .map((name) => `api/${name}`)
    expect(snapshots.sort()).toEqual(paths.filter((path) => path.startsWith('api/')).sort())

    const sizes = await measureWorkspace(root, SIZE_TARGETS)
    expect(
      Object.fromEntries(sizes.map((size) => [size.directory, [size.lines, size.target]])),
    ).toEqual(PIN_SIZES)
    expect(sizes.find((size) => size.directory === 'core')?.lines).toBe(2201)
  })

  it('FR-LANG41: given the glossary, when the evidence test reads it, then it has the rows ADR 0018 consequences list, each saying what the term is not where the ADR names a confusion, and the Oracle row reworded to an external implementation used only in tests', () => {
    const rows = glossaryRows()
    const terms = [
      'Reference implementation',
      'Language implementation',
      'Cross-language suite',
      'Spec pin',
      'Spec suite',
      'Parity map',
      'Gap reason',
      'Guarded title',
      'Divergence',
      'Wire fixture',
      'Event fixture',
      'Run fixture',
      'Fixture order',
      'Canonical JSON',
      'Data-driven scenario',
      'HTTP transport',
    ]
    expect(terms.filter((term) => !rows.has(term))).toEqual([])
    // The third column says what a term is not.
    const notToConfuse = (term: string) => rows.get(term)?.split(' | ').at(-1) ?? ''
    expect(notToConfuse('Language implementation')).toContain('*port*')
    expect(notToConfuse('Cross-language suite')).toContain('*conformance table*')
    expect(notToConfuse('Cross-language suite')).toContain('*contract suite*')
    const oracleMeaning = rows.get('Oracle')?.split(' | ')[1] ?? ''
    expect(oracleMeaning).toMatch(/^An external implementation used only in tests/)
    expect(oracleMeaning).not.toContain('reference implementation')
    expect(notToConfuse('Oracle')).toContain('the *reference implementation*')
  })
})

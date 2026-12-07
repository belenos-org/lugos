// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The evidence of M15 (plan.md) that no other test carries:
// - FR-LANG0: the reference does not change. The pin record `conformance/pin.json` names holds
//   the SHA-256 at the pin of every file under `packages/*/src` and `packages/*/test`, of every
//   `api/*.d.ts`, of every `*.test.ts` file under `scripts/test/` and `examples/`, and of every
//   file under `scripts/test/fixtures/`, captured once from git (ADR 0018, sections 1 and 8), and
//   its meta. Its keys are identities relative to their language root (ADR 0019 §2); the files
//   that may differ are those the pin window `conformance/unpinned.json` lists, each with its
//   decision (ADR 0020 §1, amended in M16 T1: decisions, 7 Dec, "M16 evidence amendments"; the
//   M17 amendments moved there from a literal table).
// - FR-LANG41 (the glossary part, T2): the glossary has the rows ADR 0018's consequences list and
//   the reworded Oracle row.
// - FR-LANG41 (the documents, T22): every divergence has a reason and a decision, and each is
//   cited by a parity gap or by the code; docs/standards.md lists RFC 8785; the root AGENTS.md
//   table lists every folder AGENTS.md. The scan of the documents for names of other frameworks
//   and vendors left on 7 Dec, when the maintainer let the documentation name them (decisions,
//   7 Dec, "Maintainer: documents may name other frameworks"); framework-names.test.ts checks
//   that the code names none.
// - FR-LANG42 (T22): each row of docs/context/usage/m15-red-evidence.md names a test that exists
//   and carries its criterion, and an element the snapshot now has; a row the rules cannot
//   confirm has a disposition in the record's "Checked in T22" table.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveReference } from '../lib/layout.ts'
import { checkReference, readPin, readPinRecord } from '../lib/pin.ts'

const root = join(import.meta.dirname, '../..')
const read = (path: string) => readFileSync(join(root, resolveReference(path)))

const record = readPinRecord(root, readPin(root))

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
  it('FR-LANG0: given a fixture of the SHA-256 at d93b935 of every file under packages/*/src and packages/*/test, of every api/*.d.ts, of every existing *.test.ts file under scripts/test/ and examples/, and of every file under scripts/test/fixtures/, when scripts/test/m15-evidence.test.ts runs, then every hash is unchanged but those of the files M17 amended (ADR 0019 §6), no listed file was added or removed under packages/, and measureWorkspace and SIZE_TARGETS give exactly the reference sizes and targets at the pin', async () => {
    expect(record.commit).toBe(readPin(root))
    const paths = Object.keys(record.files)
    expect(paths.filter((path) => path.startsWith('api/')).length).toBe(record.meta.snapshots)
    expect(paths.filter((path) => path.startsWith('scripts/test/fixtures/')).length).toBe(
      record.meta.hashFixtures,
    )
    expect(paths.length).toBeGreaterThan(700)
    // Every hash, the window, the files new under packages/, the snapshots and the sizes.
    expect(await checkReference(root)).toEqual([])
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

/** The cells of a Markdown table row, without its outer pipes. */
const cellsOf = (line: string): string[] => line.slice(2, -2).split(' | ')

/** The rows of the first table under `heading` (or of the first table at all), as cells. */
function tableRows(markdown: string, heading?: string): string[][] {
  const lines = markdown.split('\n')
  const start = heading === undefined ? 0 : lines.indexOf(heading)
  if (start === -1) return []
  const header = lines.findIndex((line, index) => index > start && line.startsWith('|---'))
  if (header === -1) return []
  const rows: string[][] = []
  for (const line of lines.slice(header + 1)) {
    if (!line.startsWith('| ')) break
    rows.push(cellsOf(line))
  }
  return rows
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

/** The criterion IDs a cell names, ranges such as `FR-I1 to FR-I3` expanded. */
function criterionIds(cell: string): string[] {
  const ids = new Set<string>()
  for (const match of cell.matchAll(/(FR-[A-Z]+)(\d+)\s*(?:to|–)\s*(?:FR-[A-Z]+)?(\d+)/g)) {
    for (let n = Number(match[2]); n <= Number(match[3]); n += 1) ids.add(`${match[1]}${n}`)
  }
  for (const match of cell.matchAll(/FR-[A-Z]+\d+/g)) ids.add(match[0])
  return [...ids]
}

/** Whether an API snapshot holds `element`: a name, `Class.member`, `Type::item` or `name(arg)`. */
function snapshotHas(snapshot: string, element: string): boolean {
  const call = /^([\w.:]+)\((\w+)\)$/.exec(element)
  if (call?.[1] && call[2]) {
    const [name, argument] = [call[1], call[2]]
    return snapshot.split('\n').some((line) => line.includes(`${name}(`) && line.includes(argument))
  }
  const text = element.split('…')[0] ?? element
  if (snapshot.includes(text)) return true
  const member = /^(\w+)\.(\w+)$/.exec(element)
  if (!member?.[1] || !member[2]) return false
  const lines = snapshot.split('\n')
  const start = lines.findIndex((line) => new RegExp(`^class ${member[1]}\\b`).test(line))
  if (start === -1) return false
  const end = lines.findIndex((line, index) => index > start && /^\S/.test(line))
  return lines
    .slice(start + 1, end === -1 ? undefined : end)
    .some((line) => new RegExp(`^\\s+(?:async )?def ${member[2]}\\(|^\\s+${member[2]}:`).test(line))
}

type RedRow = { key: string; problems: string[] }

/**
 * Checks the record of FR-LANG42 against the tree at `base`: each row's named test files exist
 * (a bare file name is in the folder of the path before it), carry one of the row's criterion IDs
 * when it names any, and each element "missing at start" is in the row's API snapshot (unless the
 * row declares none); a row that
 * repeats an earlier row's capability, language and test is a duplicate.
 */
function redRecordProblems(
  markdown: string,
  exists: (path: string) => boolean,
  text: (path: string) => string,
): RedRow[] {
  const seen = new Set<string>()
  const found: RedRow[] = []
  for (const cells of tableRows(markdown)) {
    const [capability, criterion, language, test, snapshot, missing, base] = cells
    if (capability === undefined || criterion === undefined || test === undefined) continue
    const key = `${capability} · ${language} · ${base}`
    const problems: string[] = []
    const identity = `${capability} · ${language} · ${test}`
    if (seen.has(identity)) problems.push('duplicate')
    seen.add(identity)
    let folder = ''
    const paths = spans(test)
      .filter((span) => /\.\w+$/.test(span) && !/\s/.test(span))
      .map((span) => {
        const path = span.includes('/') ? span : `${folder}/${span}`
        folder = path.slice(0, path.lastIndexOf('/'))
        return path
      })
    const missingFiles = paths.filter((path) => !exists(path))
    if (paths.length === 0 || missingFiles.length > 0) problems.push('test')
    const ids = criterionIds(criterion)
    const texts = paths.filter(exists).map(text)
    if (
      ids.length > 0 &&
      !ids.some((id) => texts.some((body) => new RegExp(`\\b${id}\\b`).test(body)))
    ) {
      problems.push('criterion')
    }
    const snapshots = spans(snapshot ?? '').filter((span) => span.startsWith('api/'))
    const bodies = snapshots.filter(exists).map(text)
    // A row may declare that no API element was missing ("none: …", "— (no new API)").
    const elements = /^(?:none|—)/.test((missing ?? '').trim()) ? [] : spans(missing ?? '')
    if (
      snapshots.length > 0 &&
      elements.some((element) => !bodies.some((body) => snapshotHas(body, element)))
    ) {
      problems.push('element')
    }
    if (problems.length > 0) found.push({ key, problems })
  }
  return found
}

/** The dispositions of the record's "Checked in T22" table, as `row / rule` keys. */
function dispositions(markdown: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const [row, rule, disposition] of tableRows(markdown, '## Checked in T22')) {
    if (row && rule) map.set(`${row.replaceAll('`', '')} / ${rule}`, disposition ?? '')
  }
  return map
}

const RED_RECORD = 'docs/context/usage/m15-red-evidence.md'

/** The files under `directory` with one of `extensions`, skipping hidden and build folders. */
function sourcesUnder(directory: string, extensions: readonly string[]): string[] {
  const found: string[] = []
  for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`
    if (entry.isDirectory()) {
      if (!/^(?:\.|target$|__pycache__$|node_modules$)/.test(entry.name)) {
        found.push(...sourcesUnder(path, extensions))
      }
    } else if (extensions.some((extension) => entry.name.endsWith(extension))) {
      found.push(path)
    }
  }
  return found
}

describe('M15 evidence, the documents (T22)', () => {
  it('FR-LANG41: given conformance/divergences.md, when the evidence test reads it, then every divergence has a difference, a reason and a decision, the rows are in numeric order, every divergence D-n the parity maps or the implementations cite is a row, and every row is cited by a parity gap or by the code', () => {
    const rows = tableRows(read('conformance/divergences.md').toString('utf8'))
    const ids = rows.map(([id]) => id ?? '')
    expect(ids.every((id) => /^D-\d+$/.test(id))).toBe(true)
    const numbers = ids.map((id) => Number(id.slice(2)))
    expect(numbers).toEqual([...numbers].sort((a, b) => a - b))
    expect(new Set(numbers).size).toBe(numbers.length)
    const incomplete = rows.filter(
      (cells) => cells.length !== 4 || cells.some((cell) => cell.trim() === ''),
    )
    expect(incomplete.map(([id]) => id)).toEqual([])

    const citing = [
      'conformance/parity/python.md',
      'conformance/parity/rust.md',
      ...sourcesUnder('python', ['.py', '.md']),
      ...sourcesUnder('rust', ['.rs', '.md']),
    ]
    const cited = new Set<string>()
    for (const path of citing) {
      for (const match of read(path)
        .toString('utf8')
        .matchAll(/\bD-(\d+)\b/g))
        cited.add(`D-${match[1]}`)
    }
    expect([...cited].filter((id) => !ids.includes(id)).sort()).toEqual([])
    expect(ids.filter((id) => !cited.has(id))).toEqual([])
  })

  it('FR-LANG41: given docs/standards.md, when the evidence test reads it, then it lists RFC 8785 as the canonical JSON of the cross-language suite, outside the conformance table that check-standards reads', () => {
    const standards = read('docs/standards.md').toString('utf8')
    const section = standards.split('\n## ').find((part) => part.includes('RFC 8785')) ?? ''
    expect(section).not.toBe('')
    expect(section.startsWith('The conformance table')).toBe(false)
    expect(section).toMatch(/^\| RFC 8785\b/m)
    expect(section).toContain('conformance/fixtures/jcs.json')
  })

  it('FR-LANG41: given the root AGENTS.md, when the evidence test reads its folder table, then it lists every folder that has an AGENTS.md, python/ and rust/ included', () => {
    const listed = [
      ...read('AGENTS.md')
        .toString('utf8')
        .matchAll(/^\| \[([\w./-]+\/)\]\(\1AGENTS\.md\) \|/gm),
    ].map((match) => match[1])
    const folders = ['.github', 'docs', 'examples', 'packages', 'python', 'rust', 'scripts']
      .flatMap((top) => [top, ...['core', 'provider-http'].map((name) => `${top}/${name}`)])
      .filter((folder) => existsSync(join(root, folder, 'AGENTS.md')))
      .map((folder) => `${folder}/`)
    expect(folders).toContain('python/')
    expect(folders).toContain('rust/')
    expect(folders.filter((folder) => !listed.includes(folder))).toEqual([])
  })

  it('FR-LANG42: given docs/context/usage/m15-red-evidence.md, when the evidence test reads it, then each row names a test that exists and carries its criterion and an element the snapshot now has, or has a disposition in the record, and every disposition answers a row the rules cannot confirm', () => {
    const markdown = read(RED_RECORD).toString('utf8')
    const rows = tableRows(markdown)
    expect(rows.length).toBeGreaterThan(150)
    const problems = redRecordProblems(
      markdown,
      (path) => existsSync(join(root, resolveReference(path))),
      (path) => read(path).toString('utf8'),
    ).flatMap(({ key, problems: rules }) =>
      rules.map((rule) => `${key.replaceAll('`', '')} / ${rule}`),
    )
    const answered = dispositions(markdown)
    expect(problems.filter((problem) => !answered.has(problem))).toEqual([])
    expect([...answered.keys()].filter((key) => !problems.includes(key))).toEqual([])
    expect(
      [...answered].filter(([, disposition]) => disposition.trim() === '').map(([key]) => key),
    ).toEqual([])
  })

  it('FR-LANG42: given a planted record, when its rows are checked, then a missing test file, a test without its criterion, an element the snapshot lacks and a repeated row are each reported, and a well-formed row is not', () => {
    const files: Record<string, string> = {
      'py/tests/test_a.py': 'def test_x(): """FR-LANG3: given …"""',
      'py/tests/test_b.py': 'def test_y(): """FR-T1: given …"""',
      'api/python/core.pyi':
        'class Agent:\n    def run(self) -> None: ...\ndef canonical(value: object, clock: int) -> str: ...\n',
    }
    const header =
      '| Capability | Criterion | Language | First test | Snapshot | Missing at start | Base | First failing assertion |\n|---|---|---|---|---|---|---|---|\n'
    const row = (capability: string, criterion: string, test: string, element: string) =>
      `| ${capability} | ${criterion} | python | ${test} | \`api/python/core.pyi\` | ${element} | \`abc\` | red |\n`
    const markdown =
      header +
      row('Good', 'FR-LANG3', '`py/tests/test_a.py`', '`canonical(clock)`') +
      row(
        'Range',
        'FR-LANG21 (FR-T1 to FR-T5)',
        '`py/tests/test_a.py`, `test_b.py`',
        '`Agent.run`',
      ) +
      row('No file', 'FR-LANG3', '`py/tests/test_c.py`', '`canonical`') +
      row('No criterion', 'FR-LANG9', '`py/tests/test_a.py` (the `x` test)', '`canonical`') +
      row('No element', 'FR-LANG3', '`py/tests/test_a.py`', '`Agent.stop`') +
      row('None declared', 'FR-LANG3', '`py/tests/test_a.py`', 'none: `_private` is private') +
      row('Good', 'FR-LANG3', '`py/tests/test_a.py`', '`canonical(clock)`')
    const found = redRecordProblems(
      markdown,
      (path) => path in files,
      (path) => files[path] ?? '',
    )
    expect(
      found.map(({ key, problems }) => `${key.split(' · ')[0]}: ${problems.join(', ')}`),
    ).toEqual([
      'No file: test, criterion',
      'No criterion: criterion',
      'No element: element',
      'Good: duplicate',
    ])
  })
})

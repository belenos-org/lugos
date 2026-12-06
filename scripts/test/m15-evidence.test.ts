// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The evidence of M15 (plan.md) that no other test carries:
// - FR-LANG0: the reference does not change. The fixture holds the SHA-256 at the pin `d93b935` of
//   every file under `packages/*/src` and `packages/*/test`, of every `api/*.d.ts`, of every
//   `*.test.ts` file under `scripts/test/` and `examples/`, and of every file under
//   `scripts/test/fixtures/`, captured once from git (ADR 0018, sections 1 and 8). Its keys are
//   identities relative to their language root (ADR 0019 §2); the files M17 amended are listed in
//   AMENDED (decisions, 7 Dec, "M17 evidence amendments").
// - FR-LANG41 (the glossary part, T2): the glossary has the rows ADR 0018's consequences list and
//   the reworded Oracle row.
// - FR-LANG41 (the documents, T22): every divergence has a reason and a decision, and each is
//   cited by a parity gap or by the code; docs/standards.md lists RFC 8785; the root AGENTS.md
//   table lists every folder AGENTS.md; no M15 public document names another agent framework or
//   vendor.
// - FR-LANG42 (T22): each row of docs/context/usage/m15-red-evidence.md names a test that exists
//   and carries its criterion, and an element the snapshot now has; a row the rules cannot
//   confirm has a disposition in the record's "Checked in T22" table.
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { layoutOf, resolveReference } from '../lib/layout.ts'
import { measureWorkspace, SIZE_TARGETS } from '../lib/size.ts'

const root = join(import.meta.dirname, '../..')
const read = (path: string) => readFileSync(join(root, resolveReference(path)))
const tree = layoutOf(root).typescript
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

type PinFixture = { commit: string; files: Record<string, string> }
const PIN_FIXTURE = 'scripts/test/fixtures/m15-pin-d93b935.json'
const fixture: PinFixture = JSON.parse(read(PIN_FIXTURE).toString('utf8'))

/** Every file under `directory` of the TypeScript tree, as identities (ADR 0019 §2). */
function filesUnder(directory: string): string[] {
  return readdirSync(join(tree, directory), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(tree.length + 1))
}

/** The reference's files under `packages/*\/src` and `packages/*\/test` in the working tree. */
function referenceFiles(): string[] {
  const packages = readdirSync(join(tree, 'packages'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
  return packages.flatMap((name) =>
    ['src', 'test']
      .map((part) => `packages/${name}/${part}`)
      .filter((directory) => existsSync(join(tree, directory)))
      .flatMap(filesUnder),
  )
}

/** The reason of the M17 amendments (ADR 0019 §6). */
const M17 = 'the layout of ADR 0019 (decisions, 7 Dec, "M17 evidence amendments")'
/** The files whose hash at the pin may differ, each with the decision that allows it. */
const AMENDED: Readonly<Record<string, string>> = {
  'examples/guides.test.ts': M17,
  'examples/readme-blocks.test.ts': M17,
  'scripts/test/m11-evidence.test.ts': M17,
  'scripts/test/m12-evidence.test.ts': M17,
  'scripts/test/m13-evidence.test.ts': M17,
  'scripts/test/m14-evidence.test.ts': M17,
  'scripts/test/pack.test.ts': M17,
  'scripts/test/pack/smoke.test.ts': M17,
  'scripts/test/reachability.test.ts': M17,
  'scripts/test/release-config.test.ts': M17,
  'scripts/test/release-version.test.ts': M17,
  'scripts/test/sbom.test.ts': M17,
  'scripts/test/usage-docs.test.ts': M17,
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
  it('FR-LANG0: given a fixture of the SHA-256 at d93b935 of every file under packages/*/src and packages/*/test, of every api/*.d.ts, of every existing *.test.ts file under scripts/test/ and examples/, and of every file under scripts/test/fixtures/, when scripts/test/m15-evidence.test.ts runs, then every hash is unchanged but those of the files M17 amended (ADR 0019 §6), no listed file was added or removed under packages/, and measureWorkspace and SIZE_TARGETS give exactly the reference sizes and targets at the pin', async () => {
    expect(fixture.commit).toBe('d93b935')
    const paths = Object.keys(fixture.files)
    expect(paths.filter((path) => path.startsWith('api/')).length).toBe(16)
    expect(paths.filter((path) => path.startsWith('scripts/test/fixtures/')).length).toBe(4)
    expect(paths.length).toBeGreaterThan(700)

    const missing = paths.filter((path) => !existsSync(join(root, resolveReference(path))))
    expect(missing).toEqual([])
    const changed = paths.filter((path) => sha256(read(path)) !== fixture.files[path])
    expect(changed.sort()).toEqual(Object.keys(AMENDED).sort())

    const listed = paths.filter((path) => path.startsWith('packages/')).sort()
    expect(referenceFiles().sort()).toEqual(listed)
    const snapshots = readdirSync(join(tree, 'api'))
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

/**
 * SHA-256 digests of the lowercase names of other agent frameworks and of vendors, kept as digests
 * so that this public file names none of them (AGENTS.md, "Public documentation").
 */
const UNNAMED = new Set([
  '07c6b9b5d5617e3120c04022ee800a285cc746f657719927fa29a8cdcd493366',
  '0b79cf2de0ee6b8ee227d9ebfe69b91aa92b1d2509641c4b743518447dbc4c68',
  '0caee180da9d0f3f29af4cd0013dc302f229b87ff05b2697f8700f592fb3a955',
  '11e0e34bd35e12185cfacd5e5a256ab4292bfa3616d8d5b74e20eca36feed228',
  '2086d0f715be4a4ddc952562fd2ebf4b87103aa1c20577746b92f887d343f716',
  '2d7f45d7b98b427f824e0c643295583e9cf013faffdb5e7095d070ff85276bf4',
  '378d20480713fb84a75d91e7c3dfb420fe535aea0529aab40ae4604fff4efeb5',
  '3a1c177e9457fd9ca858f07e34d29ed922c925c751c8d2b097f0a87ff52e536e',
  '3c362ed0ec33d74d96388006acd0243c76fd2d01cf3c05acaab4c166551cf292',
  '3f29e2edecdbc0a47b91f17802840b8d1a745e2d9fe7a14f63489c0d2f5bff34',
  '3feb1417824fbc3483e8f60c686a4baa24107d3731a264cb76acf3b7459f9a31',
  '41a24366212bb5c169dec92ce0c93dc167219a1ca9fcc6ec8d5ce27f190e0baa',
  '45d780f82c9247fc1142f8b60c12b6c6cd3d9f23dd836cfa6e84c498d2f83292',
  '49d765a2e4d7bc6d3fe07b17c6c2c69f58baccaff2c49ca5017383403d611c5b',
  '4d50c52025f8bc9d06fe9f5ca6470e9433baa8509e127b059b6b286f8b4dc71d',
  '51ccd5dbd57006df9a3c014fd5a718b53e36145ceeacfe2d623449046a993351',
  '57090017a8df30273ee714bb3d7d7f55db7f7e1c3063b9b4aa3c6a5d852bd981',
  '5d72436256ada53828b51895a94bb8489e9f1ac4fe937a8024ef1594e7045ff6',
  '5e990a9d7965a852a4fae78ee0e8d4bd76347263275b9935ef9821916989a9a9',
  '5fd7b74f4f0fa25d57f24ef828e42727aee83a8f0a5d56c543253a15893d7a76',
  '6366233f6ef384378474702390c9c5cb784f7c52ed486ac14766de2ffce79210',
  '67f2d22514622d1be30c14ee9f3cb104503a159a33a656ca91a1953aa9616429',
  '6c8f4e88ef789f9941f1e8120bd538d9edcf60be64d915f4f999edf76ea2c9b2',
  '6f7ac1823da81d2e52d1a1549ee69c85bbf8bb56d06682849e7c09da2785ce3b',
  '6fcba5d96a4fadfdd63064cf21da843c31de9a702bbee7fe306d4754fc9dd262',
  '72e8088a05b38ae3cffbc126c1c2095046c7700edab31ce35867ce8ee3ac8932',
  '73cef263081c4e542cb08d87ba6b32af146ab9ceb0a8a547712983d9ad6bffb5',
  '763268b8dbdcf327570527acbf826901b855f9bb1921e7d92b3b69a3d69052b6',
  '76e3c7bfe641ea125c0c2e1c5f89349e17b352ed128d528de2443794e7acf870',
  '79f43c3b9c23fbdf293bdba80dab38ba194fc1da79187091b3d3760dad840bf8',
  '7d1507284a5757cac6b62708a4ef00bfc5d695256489cb704f12b4b9e6255df2',
  '7d3194f79e645c42e4396dda38be04766810ec6a00d00aced3ffc2a0a1f1a9ef',
  '7dc6841f0818bcf8b7fdc531a8cb7404200df1f858f3c4a534a4f110d369facf',
  '7f871cbf905f6e0cd598b11609f33f609e60a61892ac6b37e80cf1de282ee367',
  '8d4321d936320802386311d254c4af52951abb880b47fb077edf3d89c150b289',
  '90642c3dd333bc0e602c9fa887ab0f0482886d0ed52ce8762a27a5f901528fcc',
  '920510199770f4d65cb8aaa2cd12bdb2b8c37f5b3907c50a734a0e3409da2823',
  '9d3508a8484ee2520ca5fe0e52eab835774efa3fe533267e914eb00ad78d2579',
  '9fbf261b62c1d7c00db73afb81dd97fdf20b3442e36e338cb9359b856a03bdc8',
  'acbe5993eb7b17150ad36921576f66801c9115cefaf242d0525217db110ca9b5',
  'ad3fc2c957602b6377c2bb1aba065717736fab1d12de083a7edb1206757dd788',
  'add92b9cde2bdbf3daaf65a0db79e9b1a7fa428b71b4d6ce38c742eb6dca0c1c',
  'b23b068c8142639b4246e0e924954869cb48a4de5fa9b73935a4c47231ce84a3',
  'bbdefa2950f49882f295b1285d4fa9dec45fc4144bfb07ee6acc68762d12c2e3',
  'c70eca6b0f88f44d81a41311647e50fda1ac454ec04ffd442b0eb4743a993131',
  'c857d09db23e6822e3600bc06ad8d58f92ed62bc8efd81c753f77048662cb97d',
  'c8a1d9e65757af548bf2b82578d281623683d6bc4b65d73849fd109a4d87b4f2',
  'c974063d44d9203f544c5c58e29cd1ea4842f70c8e5c947bf7fa60cffec89ca6',
  'cbc62794911ff31b2864ecd3dbbbee7ebcb7ea41c5a42e2cba377f3cfdb42811',
  'cfc35d18e7332fde265d77541e0fc0165a811854f7158046053adb9674f9e866',
  'd203a277f19a8f7d78fe8e9a621534b2cbd8ef1f0d809908ffc481e778858872',
  'd6bed788702b9a651051ed07b3252f648e6916296a0fcab65075ef8ce3463867',
  'dcc8d7506b63db23eb69667c87a92d82a8bfa0f1320fda7c40f425b5b5db8d42',
  'e1b683e26a3aad218df6aa63afe9cf57fdb5dfaf5eb20cddac14305d67f48a02',
  'e2fde0483fc8158ca118f4a1f275bc6feb0298f82ea31bc6b5cde828f5463515',
  'e3ce9cc5efa9354c42b30704bed3e17cfad9ba9968592ffaa06b41dc7256cf4c',
  'ea3f2c381cdbe297bb4054eb58f5d80f0bc074571b6a3c9411ea3e7ee06642db',
  'f15fec7e3baa8938b4b404fb5e157a65f68e9b96df382b6db162b391692a473d',
  'f3f2184b56f946c6275818ac52ec46744944aa53a6bc8b65d6c796db83529fee',
  'fc5a1047f5919892fcdf8aa79ea5d6bb6531b5c176939ef0110906cb225941c1',
  'fc5d59d6913ddf04504cad4b89e9f7182a0153158e6d1eafca1f21938b491d36',
])

/**
 * Phrases a document may keep: the Messages API's owner, named as the format's owner by the
 * maintainer's answer to P3 (decisions, 13:19, 2 Dec), and the version header that format defines.
 */
const NAMED_OWNER: Record<string, readonly string[]> = {
  'README.md': ['the format Anthropic defines'],
  'docs/standards.md': ['the API is defined by Anthropic', 'sent as `anthropic-version`'],
}

/** The words and word pairs of `text` whose digest is in `digests`, with their line numbers. */
function unnamedHits(text: string, digests: ReadonlySet<string>): number[] {
  const hits: number[] = []
  for (const [index, line] of text.split('\n').entries()) {
    const words = line
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean)
    const terms = [...words, ...words.slice(1).map((word, at) => `${words[at]} ${word}`)]
    if (terms.some((term) => digests.has(sha256(Buffer.from(term))))) hits.push(index + 1)
  }
  return hits
}

/** The public documents M15 writes or changes, which FR-LANG41 reads. */
function m15Documents(): string[] {
  const readmes = ['python', 'rust'].flatMap((language) => [
    `${language}/README.md`,
    `${language}/AGENTS.md`,
    ...readdirSync(join(root, language), { withFileTypes: true })
      .filter(
        (entry) => entry.isDirectory() && existsSync(join(root, language, entry.name, 'README.md')),
      )
      .map((entry) => `${language}/${entry.name}/README.md`),
  ])
  return [
    'README.md',
    ...readmes,
    'conformance/divergences.md',
    'conformance/parity/python.md',
    'conformance/parity/rust.md',
    'docs/context/glossary.md',
    'docs/standards.md',
    'docs/decisions/0018-multi-language-ports.md',
    RED_RECORD,
    'docs/context/usage/m15-faults-python.md',
    'docs/context/usage/m15-faults-rust.md',
  ]
}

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

  it('FR-LANG41: given the public documents M15 writes, when the evidence test reads them, then none names another agent framework or vendor, the Messages API owner named by the maintainer excepted', () => {
    const found: string[] = []
    for (const path of m15Documents()) {
      let text = read(path).toString('utf8')
      for (const phrase of NAMED_OWNER[path] ?? []) text = text.replaceAll(phrase, '')
      for (const line of unnamedHits(text, UNNAMED)) found.push(`${path}:${line}`)
    }
    expect(found).toEqual([])
  })

  it('FR-LANG41: given a document that names a planted name, as a word or inside a hyphenated word, when the scan reads it, then it reports the line', () => {
    const planted = new Set([sha256(Buffer.from('zorblax')), sha256(Buffer.from('quux corp'))])
    expect(
      unnamedHits('first line\nan adapter for Zorblax-compatible servers\nthe end', planted),
    ).toEqual([2])
    expect(unnamedHits('made by Quux Corp.', planted)).toEqual([1])
    expect(unnamedHits('zorblaxes and quux', planted)).toEqual([])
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

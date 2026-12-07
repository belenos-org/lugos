// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// M16 (plan.md, ADR 0020 §1): the pin window. FR-FU0: FR-LANG0 reads the pin, its record and the
// window `conformance/unpinned.json` instead of literals. FR-FU1: while the window is open, the
// generator writes the spec suite as it is at the pin. FR-FU2: the pin files agree on one commit
// whose record exists. Each case plants a scratch tree.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildPinnedSuite, buildSpecSuite } from '../conformance/spec-suite.ts'
import { checkAmendedHashes } from '../lib/frozen.ts'
import { REPOSITORY, referenceFile } from '../lib/layout.ts'
import {
  checkPinAgreement,
  checkReference,
  coveredIdentities,
  metaPath,
  type PinWindow,
  readPin,
  readWindow,
} from '../lib/pin.ts'
import { measureWorkspace } from '../lib/size.ts'

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

let scratch = ''
afterEach(() => {
  if (scratch !== '') rmSync(scratch, { recursive: true, force: true })
  scratch = ''
})

const PIN = 'cafe123'
const TARGETS = { core: 10, tools: 10 }
const DECISIONS = [
  '| Date | Decision | By |',
  '|---|---|---|',
  '| 7 Dec | **Maintainer: planted amendments, "Autoriser".** The planted gate may change. | Maintainer |',
  '',
].join('\n')
const CITED = { task: 'M16 T1', date: '7 Dec', decision: 'planted amendments' }

const put = (path: string, content: string) => {
  mkdirSync(join(scratch, path, '..'), { recursive: true })
  writeFileSync(join(scratch, path), content)
}
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`
const window = (files: PinWindow) => put('conformance/unpinned.json', json({ files }))

/**
 * A scratch repository at the pin: two packages, a snapshot, an example, a gate test, a hash
 * fixture, the M14 suite fixture holding the core test with its evidence test, and the record of
 * the pin with its meta, captured from these files.
 */
async function plantedPin(): Promise<string> {
  if (scratch !== '') rmSync(scratch, { recursive: true, force: true })
  scratch = mkdtempSync(join(tmpdir(), 'lugos-pin-'))
  const ts = 'typescript'
  for (const name of ['core', 'tools']) {
    put(`${ts}/packages/${name}/package.json`, json({ name: `@lugos/${name}`, files: ['dist'] }))
    put(`${ts}/packages/${name}/src/index.ts`, `export const ${name} = 1\n`)
  }
  put(`${ts}/packages/core/test/a.test.ts`, "import { it } from 'vitest'\nit('a', () => {})\n")
  put(`${ts}/api/core.d.ts`, 'export declare const core = 1;\n')
  put(`${ts}/examples/e.test.ts`, "it('an example', () => {})\n")
  put('scripts/test/s.test.ts', "it('a gate', () => {})\n")
  put('scripts/test/fixtures/f.json', '{}\n')
  put(
    'scripts/test/fixtures/m14-suite-badfabc.json',
    json({ commit: 'badfabc', files: { 'packages/core/test/a.test.ts': { sha256: '0' } } }),
  )
  put(
    'scripts/test/m14-evidence.test.ts',
    "const AMENDED: Record<string, string> = {\n  'scripts/test/s.test.ts': 'a reason',\n}\n",
  )
  put('docs/context/decisions.md', DECISIONS)
  put('conformance/pin.json', json({ commit: PIN }))
  window({})
  const files = Object.fromEntries(
    coveredIdentities(scratch).map((id) => {
      const path = /^(?:packages|examples|api)\//.test(id) ? `${ts}/${id}` : id
      return [id, sha256(readFileSync(join(scratch, path)))]
    }),
  )
  const sizes = await measureWorkspace(scratch, TARGETS)
  const meta = {
    sizes: Object.fromEntries(sizes.map((size) => [size.directory, [size.lines, size.target]])),
    snapshots: 1,
    hashFixtures: 2,
    coreLines: 1,
    suite: { waves: {}, templateFiles: [] },
  }
  put(`scripts/test/fixtures/m15-pin-${PIN}.json`, json({ commit: PIN, files, meta }))
  return scratch
}

/** Whether the pin is the first one, whose record keeps its meta in a sibling file. */
const firstPin = () => existsSync(referenceFile(REPOSITORY, metaPath(readPin(REPOSITORY))))

describe('the pin window', () => {
  it('FR-FU0: given a pin record with its meta, an empty pin window and a scratch tree at the pin, when the FR-LANG0 check runs, then it passes; and every covered file of the real tree that differs from d93b935 is in the window with an existing decisions row', async () => {
    const root = await plantedPin()
    expect(await checkReference(root, { targets: TARGETS })).toEqual([])
    expect(await checkReference(REPOSITORY)).toEqual([])
    // The window is open while the pin is the first one, whose meta is a sibling file; the pin
    // move empties it (FR-FU17; amended in M16 T12).
    if (firstPin()) expect(Object.keys(readWindow(REPOSITORY)).length).toBeGreaterThan(0)
  })

  it('FR-FU0: given a covered reference source changed and listed with its decision, when the FR-LANG0 check runs, then it passes, and its package is measured against SIZE_TARGETS instead of the record; above its target, the package fails', async () => {
    const root = await plantedPin()
    put('typescript/packages/core/src/index.ts', 'export const core = 2\nexport const more = 3\n')
    window({ 'packages/core/src/index.ts': [CITED] })
    expect(await checkReference(root, { targets: TARGETS })).toEqual([])
    put('typescript/packages/core/src/index.ts', 'export const a = 1\n'.repeat(11))
    expect(await checkReference(root, { targets: TARGETS })).toEqual([
      'packages/core: 11 non-test lines, above its size target of 10 (it holds a file the pin window lists)',
    ])
  })

  it('FR-FU0: given a covered file changed and not listed, a listed file that does not differ, a new file under packages/ not listed, a changed api/*.d.ts not listed, or a package whose size or target differs from the record, when the FR-LANG0 check runs, then each fails naming the file and the rule', async () => {
    let root = await plantedPin()
    put('typescript/packages/core/src/index.ts', 'export const core = 2\n')
    expect(await checkReference(root, { targets: TARGETS })).toEqual([
      'packages/core/src/index.ts: differs from the pin record cafe123, and conformance/unpinned.json does not list it',
    ])

    root = await plantedPin()
    window({ 'packages/tools/src/index.ts': [CITED] })
    expect(await checkReference(root, { targets: TARGETS })).toEqual([
      'packages/tools/src/index.ts: listed in conformance/unpinned.json, but equal to the pin record cafe123',
    ])

    root = await plantedPin()
    put('typescript/packages/core/test/new.test.ts', "it('new', () => {})\n")
    expect(await checkReference(root, { targets: TARGETS })).toEqual([
      'packages/core/test/new.test.ts: new under packages/, and conformance/unpinned.json does not list it',
    ])

    root = await plantedPin()
    put('typescript/api/core.d.ts', 'export declare const core = 2;\n')
    expect(await checkReference(root, { targets: TARGETS })).toEqual([
      'api/core.d.ts: differs from the pin record cafe123, and conformance/unpinned.json does not list it',
    ])

    root = await plantedPin()
    expect(await checkReference(root, { targets: { ...TARGETS, tools: 12 } })).toEqual([
      'packages/tools: 1 non-test lines and target 12, but the pin record cafe123 has 1 and 10',
    ])
  })

  it('FR-FU0: given a covered gate test under scripts/test/ changed and listed with its decision, then unlisted, then listed citing no existing decisions row, when the FR-LANG0 check runs, then it passes, then fails naming the file, then fails naming the citation', async () => {
    const root = await plantedPin()
    put('scripts/test/s.test.ts', "it('a gate, amended', () => {})\n")
    window({ 'scripts/test/s.test.ts': [CITED] })
    expect(await checkReference(root, { targets: TARGETS })).toEqual([])
    window({})
    expect(await checkReference(root, { targets: TARGETS })).toEqual([
      'scripts/test/s.test.ts: differs from the pin record cafe123, and conformance/unpinned.json does not list it',
    ])
    window({ 'scripts/test/s.test.ts': [{ ...CITED, decision: 'unplanted amendments' }] })
    expect(await checkReference(root, { targets: TARGETS })).toEqual([
      'scripts/test/s.test.ts: conformance/unpinned.json cites decisions, 7 Dec, "unplanted amendments", which docs/context/decisions.md does not have',
    ])
  })

  it('FR-FU0: given a listed existing reference test file that the M14 suite holds, when the FR-LANG0 check runs, then it fails until scripts/test/m14-evidence.test.ts has an AMENDED row for it', async () => {
    const root = await plantedPin()
    put(
      'typescript/packages/core/test/a.test.ts',
      "import { it } from 'vitest'\nit('b', () => {})\n",
    )
    window({ 'packages/core/test/a.test.ts': [CITED] })
    expect(await checkReference(root, { targets: TARGETS })).toEqual([
      'packages/core/test/a.test.ts: listed in conformance/unpinned.json, but scripts/test/m14-evidence.test.ts has no AMENDED row for it, though its suite m14-suite-badfabc holds it',
    ])
    put(
      'scripts/test/m14-evidence.test.ts',
      "const AMENDED: Record<string, string> = {\n  'packages/core/test/a.test.ts': 'a reason',\n}\n",
    )
    // The evidence test is itself covered by the record, so its amendment is listed too.
    window({
      'packages/core/test/a.test.ts': [CITED],
      'scripts/test/m14-evidence.test.ts': [CITED],
    })
    expect(await checkReference(root, { targets: TARGETS })).toEqual([])
  })

  it('FR-FU0: given the real tree at d93b935 with the thirteen M17 files in the window, when the FR-LANG0 check runs, then it passes, and fails naming the file when any one of them leaves the window', async () => {
    const real = readWindow(REPOSITORY)
    const m17 = Object.keys(real).filter((path) =>
      real[path]?.some((change) => change.decision === 'M17 evidence amendments'),
    )
    // After the pin move the pinned tree holds the M17 edits and the window lists none of them
    // (amended in M16 T12).
    expect(m17.length).toBe(firstPin() ? 13 : 0)
    expect(await checkReference(REPOSITORY)).toEqual([])
    for (const path of m17) {
      const { [path]: _, ...rest } = real
      expect(await checkReference(REPOSITORY, { window: rest })).toEqual([
        `${path}: differs from the pin record d93b935, and conformance/unpinned.json does not list it`,
      ])
    }
  })

  it("FR-FU1: given the open window and a scratch tree with a listed new test file, a listed changed test file and an unlisted new test file, when the generator builds the spec suite, then it is the pin's: the listed new file is absent, the listed changed file keeps its committed entry, whose hash is the record's, the header's counts equal the record's meta, and the unlisted new file fails it naming the file", async () => {
    const root = await plantedPin()
    const test = (body: string) => `import { it } from 'vitest'\n${body}\n`
    put('typescript/packages/core/test/b.test.ts', test("it.each([[1]])('row %s', () => {})"))
    const pinned = await buildSpecSuite(root, PIN)
    put('conformance/spec-suite.json', json(pinned))
    const record = JSON.parse(
      readFileSync(join(root, `scripts/test/fixtures/m15-pin-${PIN}.json`), 'utf8'),
    )
    record.files['packages/core/test/b.test.ts'] = pinned.files[1]?.sha256
    record.meta.suite = { waves: { '1': { each: 1, dynamic: 0 } }, templateFiles: [] }
    put(`scripts/test/fixtures/m15-pin-${PIN}.json`, json(record))

    put('typescript/packages/core/test/b.test.ts', test(`it(\`b ${'$'}{1}\`, () => {})`))
    put('typescript/packages/core/test/c.test.ts', test("it.each([[2]])('new %s', () => {})"))
    window({
      'packages/core/test/b.test.ts': [CITED],
      'packages/core/test/c.test.ts': [CITED],
    })
    const suite = await buildPinnedSuite(root, PIN)
    expect(suite).toEqual(pinned)
    expect(suite.files.map((file) => file.path)).toEqual([
      'packages/core/test/a.test.ts',
      'packages/core/test/b.test.ts',
    ])
    expect(suite.files[1]?.sha256).toBe(record.files['packages/core/test/b.test.ts'])
    expect(suite.counts.core?.each).toBe(record.meta.suite.waves['1'].each)
    expect(suite.counts.core?.template).toBe(0)

    put('typescript/packages/core/test/d.test.ts', test("it('unlisted', () => {})"))
    await expect(buildPinnedSuite(root, PIN)).rejects.toThrow(
      'packages/core/test/d.test.ts: a test file new since the pin cafe123, and conformance/unpinned.json does not list it',
    )
  })

  it('FR-FU2: given a scratch tree whose conformance/pin.json, PIN, spec-suite header, fixture headers and pin record name one planted commit, then trees where one of them names another commit or the record is missing, when the pin agreement is checked, then the consistent tree passes and each other fails naming the file', async () => {
    const root = await plantedPin()
    const fixturesTs = (pin: string) =>
      `/** The reference commit. */\nexport const PIN = '${pin}'\n`
    const event = (pin: string) => `{"driver":"data","fixture":"events","pin":"${pin}"}\n{}\n`
    const resume = (pin: string) => json({ fixture: 'runs', pin })
    const consistent = () => {
      put('conformance/pin.json', json({ commit: PIN }))
      put('scripts/conformance/fixtures.ts', fixturesTs(PIN))
      put('conformance/spec-suite.json', json({ pin: PIN, counts: {}, files: [] }))
      put('conformance/fixtures/events/text-run/a.jsonl', event(PIN))
      put('conformance/fixtures/runs/approval/resume.json', resume(PIN))
    }
    consistent()
    expect(checkPinAgreement(root)).toEqual([])

    const other = 'beef456'
    const cases: [string, () => void][] = [
      [
        'scripts/conformance/fixtures.ts',
        () => put('scripts/conformance/fixtures.ts', fixturesTs(other)),
      ],
      [
        'conformance/spec-suite.json',
        () => put('conformance/spec-suite.json', json({ pin: other })),
      ],
      [
        'conformance/fixtures/events/text-run/a.jsonl',
        () => put('conformance/fixtures/events/text-run/a.jsonl', event(other)),
      ],
      [
        'conformance/fixtures/runs/approval/resume.json',
        () => put('conformance/fixtures/runs/approval/resume.json', resume(other)),
      ],
    ]
    for (const [file, plant] of cases) {
      consistent()
      plant()
      expect(checkPinAgreement(root), file).toEqual([
        `${file}: names the pin ${other}, but conformance/pin.json names ${PIN}`,
      ])
    }
    consistent()
    put('conformance/pin.json', json({ commit: other }))
    put(`scripts/test/fixtures/m15-pin-${other}.json`, json({ commit: other, files: {}, meta: {} }))
    expect(checkPinAgreement(root).length).toBe(4)
    rmSync(join(root, `scripts/test/fixtures/m15-pin-${other}.json`))
    put('scripts/conformance/fixtures.ts', fixturesTs(other))
    put('conformance/spec-suite.json', json({ pin: other }))
    put('conformance/fixtures/events/text-run/a.jsonl', event(other))
    put('conformance/fixtures/runs/approval/resume.json', resume(other))
    expect(checkPinAgreement(root)).toEqual([
      `scripts/test/fixtures/m15-pin-${other}.json: the record of the pin ${other} is missing`,
    ])
  })

  it('FR-FU2: given the gate tests that read the pin, when they are scanned, then none names the pin commit outside a test title and the name of its record, and the real tree agrees on one pin whose record exists', () => {
    expect(checkPinAgreement(REPOSITORY)).toEqual([])
    const pin = JSON.parse(readFileSync(join(REPOSITORY, 'conformance/pin.json'), 'utf8')).commit
    const gates = [
      'scripts/test/m15-evidence.test.ts',
      'scripts/test/conformance/spec-suite.test.ts',
      'scripts/test/conformance/runs.test.ts',
      'scripts/test/layout.test.ts',
    ]
    const naming = gates.filter((path) =>
      readFileSync(join(REPOSITORY, path), 'utf8')
        .replace(/\bit\('(?:[^'\\]|\\.)*'/g, '')
        .replaceAll(`m15-pin-${pin}`, '')
        .includes(pin),
    )
    expect(naming).toEqual([])
  })
})

describe('the amendment table of FR-GOV1', () => {
  const recorded = { 'packages/core/src/a.ts': 'a0', 'packages/core/src/b.ts': 'b0' }
  const decision = 'decisions, 7 Dec, "planted"'
  it('given the frozen core hashes and an amendment table, when a file changed and is listed with its new hash, then the check passes; when it changed unlisted, is listed with another hash, is listed but unchanged, is new unlisted or was removed, then it fails naming the file', () => {
    const changed = { ...recorded, 'packages/core/src/a.ts': 'a1' }
    expect(
      checkAmendedHashes(recorded, changed, {
        'packages/core/src/a.ts': { sha256: 'a1', decision },
      }),
    ).toEqual([])
    expect(checkAmendedHashes(recorded, changed, {})).toEqual([
      'packages/core/src/a.ts: differs from its recorded hash and the amendment table does not list it',
    ])
    expect(
      checkAmendedHashes(recorded, changed, {
        'packages/core/src/a.ts': { sha256: 'a2', decision },
      }),
    ).toEqual(['packages/core/src/a.ts: its SHA-256 is a1, but the amendment table lists a2'])
    expect(
      checkAmendedHashes(recorded, recorded, {
        'packages/core/src/b.ts': { sha256: 'b0', decision },
      }),
    ).toEqual([
      'packages/core/src/b.ts: listed in the amendment table, but equal to its recorded hash',
    ])
    expect(
      checkAmendedHashes(recorded, { ...recorded, 'packages/core/src/c.ts': 'c0' }, {}),
    ).toEqual(['packages/core/src/c.ts: added and the amendment table does not list it'])
    expect(checkAmendedHashes(recorded, { 'packages/core/src/a.ts': 'a0' }, {})).toEqual([
      'packages/core/src/b.ts: removed and the amendment table does not list it',
    ])
  })
})

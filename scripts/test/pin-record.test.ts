// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-FU2 (M16, ADR 0020 §1): the pin record against git. The host pipes `git cat-file --batch`
// into `scripts/pin-record.ts`, which reads the blobs of the pin commit at that commit's layout;
// these tests feed it planted blob data, since the containers have no git.
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { captureRecord, type PinRecord, requestsFor, verifyRecord } from '../lib/pin-record.ts'

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

const SIZE_SOURCE = [
  'export const SIZE_TARGETS: Readonly<Record<string, number>> = {',
  '  core: 2300,',
  "  'provider-http': 1650,",
  '}',
  '',
].join('\n')

/** The files of a planted commit, by identity (ADR 0019 §2). */
const FILES: Record<string, string> = {
  'api/core.d.ts': 'export declare const a: 1;\n',
  'packages/core/src/index.ts': '// a comment\nexport const a = 1\n\nexport const b = 2\n',
  'packages/core/src/index.test.ts': 'export const notCounted = 1\n',
  'packages/core/test/a.test.ts': [
    "import { it } from 'vitest'",
    "it.each([[1], [2]])('case %s', () => {})",
    `it(\`given ${'$'}{name}\`, () => {})`,
    'for (const { name, run } of cases) it(name, run)',
    '',
  ].join('\n'),
  'packages/provider-http/src/index.ts': 'export const c = 3\n',
  'packages/provider-http/test/b.test.ts': "import { it } from 'vitest'\nit('plain', () => {})\n",
  'examples/e.test.ts': "it('an example', () => {})\n",
  'scripts/test/s.test.ts': "it('a gate', () => {})\n",
  'scripts/test/fixtures/f.json': '{}\n',
}
const IDENTITIES = Object.keys(FILES).sort()

/** `git cat-file --batch` output for `requests` against the planted objects. */
function batch(requests: readonly string[], objects: Readonly<Record<string, string>>): Buffer {
  const parts: Buffer[] = []
  for (const request of requests) {
    const content = objects[request]
    if (content === undefined) {
      parts.push(Buffer.from(`${request} missing\n`))
      continue
    }
    const type = request.includes(':')
      ? request.endsWith(':typescript/packages')
        ? 'tree'
        : 'blob'
      : 'commit'
    const bytes = Buffer.from(content)
    const oid = sha256(`${type}${request}`).slice(0, 40)
    parts.push(Buffer.from(`${oid} ${type} ${bytes.length}\n`), bytes, Buffer.from('\n'))
  }
  return Buffer.concat(parts)
}

/** The objects of a planted commit `commit`, its TypeScript tree under `prefix`. */
function commitObjects(commit: string, prefix: '' | 'typescript/'): Record<string, string> {
  const objects: Record<string, string> = {
    [`${commit}^{commit}`]: 'tree 0000\n\nA planted commit\n',
    [`${commit}:scripts/lib/size.ts`]: SIZE_SOURCE,
  }
  if (prefix !== '') objects[`${commit}:typescript/packages`] = 'a tree\n'
  for (const [id, text] of Object.entries(FILES)) {
    const shared = id.startsWith('scripts/')
    objects[`${commit}:${shared ? '' : prefix}${id}`] = text
  }
  return objects
}

const BEFORE = 'aaaa111'
const AFTER = 'bbbb222'
const before = commitObjects(BEFORE, '')
const after = commitObjects(AFTER, 'typescript/')

describe('the pin record', () => {
  it('FR-FU2: given planted blob data of a commit before M17 (packages/… at the root) and one after (typescript/packages/…), when pin-record.ts captures each from git cat-file --batch output, then the record holds the SHA-256 of every identity and the meta read from those blobs (sizes and targets at the commit, snapshot and hash-fixture counts, core lines, the suite counts per wave and the files with template titles), the same for both layouts, and verify passes on each', () => {
    const records: PinRecord[] = []
    for (const [commit, objects] of [
      [BEFORE, before],
      [AFTER, after],
    ] as const) {
      const requests = requestsFor(commit, IDENTITIES)
      const record = captureRecord(commit, IDENTITIES, batch(requests, objects))
      expect(record.commit).toBe(commit)
      expect(record.files).toEqual(
        Object.fromEntries(IDENTITIES.map((id) => [id, sha256(FILES[id] ?? '')])),
      )
      expect(verifyRecord(record, batch(requests, objects))).toEqual([])
      records.push(record)
    }
    expect(records[0]?.meta).toEqual(records[1]?.meta)
    expect(records[0]?.meta).toEqual({
      sizes: { core: [2, 2300], 'provider-http': [1, 1650] },
      snapshots: 1,
      hashFixtures: 1,
      coreLines: 2,
      suite: {
        waves: { '1': { each: 1, dynamic: 1 }, '2': { each: 0, dynamic: 0 } },
        templateFiles: ['packages/core/test/a.test.ts'],
      },
    })
  })

  it('FR-FU2: given the record of a planted commit, when verify reads blob data with one wrong blob, a missing path, a wrong meta, a pin absent from the history, or the commit read with the other layout, then each fails naming the path or the pin', () => {
    const requests = (commit: string) => requestsFor(commit, IDENTITIES)
    const record = captureRecord(BEFORE, IDENTITIES, batch(requests(BEFORE), before))
    const recordAfter = captureRecord(AFTER, IDENTITIES, batch(requests(AFTER), after))

    const wrong = { ...before, [`${BEFORE}:packages/core/src/index.ts`]: 'export const a = 2\n' }
    expect(verifyRecord(record, batch(requests(BEFORE), wrong))).toEqual([
      `packages/core/src/index.ts at ${BEFORE}: its SHA-256 differs from the pin record`,
    ])

    const missing = { ...before }
    delete missing[`${BEFORE}:scripts/test/s.test.ts`]
    expect(verifyRecord(record, batch(requests(BEFORE), missing))).toEqual([
      `scripts/test/s.test.ts at ${BEFORE}: missing`,
    ])

    const meta = { ...record, meta: { ...record.meta, coreLines: 3 } }
    expect(verifyRecord(meta, batch(requests(BEFORE), before))).toEqual([
      `meta.coreLines of the pin record of ${BEFORE}: the record has 3, the blobs at ${BEFORE} give 2`,
    ])

    const absent = { ...before }
    delete absent[`${BEFORE}^{commit}`]
    expect(verifyRecord(record, batch(requests(BEFORE), absent))[0]).toBe(
      `pin ${BEFORE}: not in the history (a shallow clone, or a squashed or rebased branch)`,
    )

    // Read with the other layout, every file of the TypeScript tree is missing.
    const asAfter = verifyRecord(record, batch(requests(BEFORE), before), 'typescript')
    expect(asAfter).toContain(`typescript/packages/core/src/index.ts at ${BEFORE}: missing`)
    const asBefore = verifyRecord(recordAfter, batch(requests(AFTER), after), 'root')
    expect(asBefore).toContain(`packages/core/src/index.ts at ${AFTER}: missing`)
    expect(asBefore).not.toContain(`scripts/test/s.test.ts at ${AFTER}: missing`)
  })

  it('FR-FU2: given git cat-file --batch output that is empty or does not answer every request, when verify reads it, then it fails', () => {
    const record = captureRecord(BEFORE, IDENTITIES, batch(requestsFor(BEFORE, IDENTITIES), before))
    expect(verifyRecord(record, Buffer.alloc(0))).not.toEqual([])
    expect(() => captureRecord(BEFORE, IDENTITIES, Buffer.alloc(0))).toThrow(/pin-record/)
  })
})

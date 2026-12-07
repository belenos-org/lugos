// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-PRT0 (M18, ADR 0021 §2): the pin record's `meta` holds the spec suite's counts of wave 3
// (`context`, `models`, `governance`) beside those of waves 1 and 2, so the record of the M18 pin
// freezes them. A wave after the second is written when the commit holds a test file of one of its
// packages; a record captured before M18 holds none, and `verify` compares the waves it holds.
// `pin-record.test.ts` (FR-FU2) keeps its planted commits, which hold no wave-3 test file.
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { captureRecord, requestsFor, verifyRecord } from '../lib/pin-record.ts'

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

const SIZE_SOURCE = 'export const SIZE_TARGETS = {\n  core: 2300,\n  models: 400,\n}\n'

/** The files of a planted commit after M17, by identity: a wave-1 and two wave-3 test files. */
const FILES: Record<string, string> = {
  'packages/core/src/index.ts': 'export const a = 1\n',
  'packages/core/test/a.test.ts': "import { it } from 'vitest'\nit('plain', () => {})\n",
  'packages/models/src/index.ts': 'export const m = 1\n',
  'packages/models/test/m.test.ts': [
    "import { it } from 'vitest'",
    "it.each([[1], [2]])('case %s', () => {})",
    "it.each([[3]])('other %s', () => {})",
    '',
  ].join('\n'),
  'packages/governance/test/g.test.ts':
    "import { it } from 'vitest'\nfor (const { name, run } of cases) it(name, run)\n",
}
const IDENTITIES = Object.keys(FILES).sort()
const COMMIT = 'cccc333'

/** `git cat-file --batch` output for `requests` against the planted objects. */
function batch(requests: readonly string[], objects: Readonly<Record<string, string>>): Buffer {
  const parts: Buffer[] = []
  for (const request of requests) {
    const content = objects[request]
    if (content === undefined) {
      parts.push(Buffer.from(`${request} missing\n`))
      continue
    }
    const type = request.endsWith(':typescript/packages')
      ? 'tree'
      : request.includes(':')
        ? 'blob'
        : 'commit'
    const bytes = Buffer.from(content)
    parts.push(
      Buffer.from(`${sha256(request).slice(0, 40)} ${type} ${bytes.length}\n`),
      bytes,
      Buffer.from('\n'),
    )
  }
  return Buffer.concat(parts)
}

const objects: Record<string, string> = {
  [`${COMMIT}^{commit}`]: 'tree 0000\n\nA planted commit\n',
  [`${COMMIT}:typescript/packages`]: 'a tree\n',
  [`${COMMIT}:scripts/lib/size.ts`]: SIZE_SOURCE,
  ...Object.fromEntries(
    Object.entries(FILES).map(([id, text]) => [`${COMMIT}:typescript/${id}`, text]),
  ),
}
const output = batch(requestsFor(COMMIT, IDENTITIES), objects)

describe('the pin record of wave 3', () => {
  it('FR-PRT0: given a commit holding wave-3 test files, when pin-record.ts captures it, then the meta holds the suite counts of wave 3 beside waves 1 and 2, and verify passes', () => {
    const record = captureRecord(COMMIT, IDENTITIES, output)
    expect(record.meta.suite.waves).toEqual({
      '1': { each: 0, dynamic: 0 },
      '2': { each: 0, dynamic: 0 },
      '3': { each: 2, dynamic: 1 },
    })
    expect(verifyRecord(record, output)).toEqual([])

    const wrong = {
      ...record,
      meta: {
        ...record.meta,
        suite: {
          ...record.meta.suite,
          waves: { ...record.meta.suite.waves, '3': { each: 1, dynamic: 1 } },
        },
      },
    }
    expect(verifyRecord(wrong, output)).toEqual([
      `meta.suite of the pin record of ${COMMIT}: the record has ${JSON.stringify(wrong.meta.suite)}, the blobs at ${COMMIT} give ${JSON.stringify(record.meta.suite)}`,
    ])
  })

  it('FR-PRT0: given a record captured before M18, which holds no wave 3, when verify reads a commit holding wave-3 test files, then it compares the waves the record holds and passes', () => {
    const record = captureRecord(COMMIT, IDENTITIES, output)
    const { '3': _wave3, ...earlier } = record.meta.suite.waves
    const before = {
      ...record,
      meta: { ...record.meta, suite: { ...record.meta.suite, waves: earlier } },
    }
    expect(verifyRecord(before, output)).toEqual([])
  })
})

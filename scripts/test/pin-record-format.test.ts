// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// lugos-llp: `scripts/pin-record.ts capture` writes the record as Biome formats it, so that a pin
// move needs no `biome format --write` by hand before `biome ci` accepts the record.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { type PinRecord, recordText } from '../lib/pin-record.ts'

const REPOSITORY = join(import.meta.dirname, '../..')

/** A small planted record: short arrays fit on one line, objects stay expanded. */
const PLANTED: PinRecord = {
  commit: 'abc1234',
  files: { 'api/core.d.ts': 'f'.repeat(64) },
  meta: {
    sizes: { core: [12, 2300], 'provider-http': [3, null] },
    snapshots: 1,
    hashFixtures: 0,
    coreLines: 12,
    suite: {
      waves: { '1': { each: 2, dynamic: 0 } },
      templateFiles: ['packages/core/test/a.test.ts'],
    },
  },
}

const EXPECTED = `{
  "$comment": "The SHA-256 at abc1234 of every covered file and its meta, captured from git by scripts/pin-record.ts (ADR 0020 §1).",
  "commit": "abc1234",
  "files": {
    "api/core.d.ts": "${'f'.repeat(64)}"
  },
  "meta": {
    "sizes": {
      "core": [12, 2300],
      "provider-http": [3, null]
    },
    "snapshots": 1,
    "hashFixtures": 0,
    "coreLines": 12,
    "suite": {
      "waves": {
        "1": {
          "each": 2,
          "dynamic": 0
        }
      },
      "templateFiles": ["packages/core/test/a.test.ts"]
    }
  }
}
`

describe('lugos-llp: the captured record is Biome-formatted', () => {
  it('writes short arrays on one line and keeps objects expanded', () => {
    expect(recordText('abc1234', PLANTED)).toBe(EXPECTED)
  })

  it('gives back the committed record of 91128970 byte for byte', () => {
    const path = join(REPOSITORY, 'scripts/test/fixtures/m15-pin-91128970.json')
    const text = readFileSync(path, 'utf8')
    const { $comment: _comment, ...record } = JSON.parse(text) as PinRecord & { $comment: string }
    expect(recordText('91128970', record)).toBe(text)
  })
})

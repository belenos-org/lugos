// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-EVL24 (plan.md, M11): the red-evidence record names, for every capability, a first test that
// exists and carries its criterion, and an export that 0.9.0 lacked and the package now has.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveReference } from '../lib/layout.ts'

const root = join(import.meta.dirname, '../..')
const CAPABILITIES = [
  'FR-EVL1',
  'FR-EVL6',
  'FR-EVL7',
  'FR-EVL11',
  'FR-EVL16',
  'FR-EVL17',
  'FR-EVL22',
  'FR-EVL13',
  'FR-EVL23',
]

describe('M11 red evidence', () => {
  it('FR-EVL24: given the red-evidence record of M11, when it is read, then each capability of FR-EVL24 has a row whose first test exists and carries its criterion, and whose missing export is now public', () => {
    const record = readFileSync(join(root, 'docs/context/usage/m11-red-evidence.md'), 'utf8')
    const api = readFileSync(join(root, resolveReference('api/evals.d.ts')), 'utf8')
    const rows = record
      .split('\n')
      .map((line) => line.match(/^\| [^|]+ \| (FR-EVL\d+) \| `([^`]+)` \| `([^`]+)` \|/))
      .flatMap((match) =>
        match ? [{ id: match[1] ?? '', file: match[2] ?? '', missing: match[3] ?? '' }] : [],
      )

    expect(rows.map((row) => row.id).sort()).toEqual([...CAPABILITIES].sort())
    for (const { id, file, missing } of rows) {
      expect(existsSync(join(root, resolveReference(file))), file).toBe(true)
      expect(readFileSync(join(root, resolveReference(file)), 'utf8')).toContain(`'${id}: given`)
      expect(api, missing).toMatch(new RegExp(`export declare function ${missing}\\b`))
    }
  })
})

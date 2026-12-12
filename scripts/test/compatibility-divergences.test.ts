// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// docs/compatibility.md names every open temporary divergence of a port, also one that no reference
// test entry shows, such as the pending cases of `conformance/fixtures/retries/` (D-62).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readCompatibility } from '../lib/compatibility.ts'

const ROOT = join(import.meta.dirname, '../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

describe('the temporary divergences of the ports', () => {
  it('given the rows of divergences.md that a port must still close, when the compatibility matrix, the parity map and the changelog of that port are read, then each names them', async () => {
    const open = [
      ...read('conformance/divergences.md').matchAll(/^\| (D-\d+) \| \*\*Temporary\*\*(.*)$/gm),
    ]
    expect(open.map(([, id]) => id)).toContain('D-62')
    const matrix = (await readCompatibility(ROOT)).split('\n')
    for (const language of ['Python', 'Rust']) {
      const ids = open.flatMap(([, id = '', text = '']) => (text.includes(language) ? [id] : []))
      const row = matrix.findLast((line) => line.startsWith(`| ${language} | `))
      const follows = read(`${language.toLowerCase()}/CHANGELOG.md`)
        .split('\n')
        .find((line) => line.startsWith('Follows the reference at'))
      const map = read(`conformance/parity/${language.toLowerCase()}.md`)
      for (const id of ids) {
        const named = [row, follows, map].map((text) => new RegExp(`${id}\\b`).test(text ?? ''))
        expect({ language, id, named }).toEqual({ language, id, named: [true, true, true] })
      }
    }
  })
})

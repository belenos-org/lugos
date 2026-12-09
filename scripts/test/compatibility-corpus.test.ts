// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// ADR 0023, Q5: docs/compatibility.md promises data written by an older release only where the
// data corpus (`conformance/corpus/`) holds it and the interop stage reads it.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { compatibilityMarkdown, readCompatibility } from '../lib/compatibility.ts'

const ROOT = join(import.meta.dirname, '../..')
const PORTS = [
  {
    language: 'Python',
    version: '0.1.0',
    registry: 'PyPI',
    ported: 827,
    total: 831,
    divergences: [],
  },
] as const

describe('the data promise of docs/compatibility.md', () => {
  it('names each release of the corpus with what it wrote, and promises nothing of another release', () => {
    const text = compatibilityMarkdown('a912c290', '0.9.0', PORTS, [
      { name: 'TypeScript', version: '0.9.0', sealed: false },
      { name: 'Python', version: '0.1.0', sealed: true },
    ])
    expect(text).toContain(
      '- **Data written by a published release:** the current code of the three languages resumes the run records that TypeScript 0.9.0 wrote, and the run records and sealed stores that Python 0.1.0 wrote, which the [data corpus](../conformance/corpus/) keeps; the `interop` stage tests it at every commit. Data written by any other release is not promised before 1.0.',
    )
  })

  it('promises no older data when the corpus is empty', () => {
    const text = compatibilityMarkdown('a912c290', '0.9.0', PORTS, [])
    expect(text).toContain('Data written by an older release is not promised before 1.0.')
    expect(text).not.toContain('data corpus')
  })

  it('states the promise for the corpus of the tree, in the file the generator wrote', async () => {
    const text = await readCompatibility(ROOT)
    expect(text).toContain(
      'resumes the run records that TypeScript 0.9.0 wrote, and the run records and sealed stores that Python 0.1.0 and Rust 0.1.1 wrote',
    )
    expect(readFileSync(join(ROOT, 'docs/compatibility.md'), 'utf8')).toBe(text)
  })
})

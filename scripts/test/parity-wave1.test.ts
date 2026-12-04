// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG13 and FR-LANG25 (ADR 0018, section 4): the wave-1 thresholds of a language's parity map
// at the end of its wave-1 closure (T11 for Python, T18 for Rust). check-parity checks the map's shape and counts; this test
// reads the committed map for the thresholds, which check-parity enforces only once the milestone
// is in exit.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseParityMap, WAVE_1 } from '../lib/parity.ts'

const ROOT = join(import.meta.dirname, '..', '..')
const STRICT = ['acceptance', 'unit', 'conformance', 'contracts', 'endpoints']

/**
 * Wave-1 rows left pending with the maintainer's decision outstanding, each with its reason. The
 * core's vector port (search-documents-through-a-vector-port) would take the Python core past its
 * tripwire of 3,150 lines (ADR 0018, section 9), so T11 stopped before porting it.
 */
const AWAITING: Readonly<Record<string, string>> = {
  'packages/core/test/usage/search-documents-through-a-vector-port.test.ts':
    'the vector port passes the Python core tripwire: the maintainer decides',
}

/** The wave-1 problems of a parity map, each naming its row; `awaiting` rows are skipped. */
function wave1Problems(
  text: string,
  awaiting: Readonly<Record<string, string>> = AWAITING,
): string[] {
  const guarded: { file: string; title: string }[] = JSON.parse(
    readFileSync(join(ROOT, 'conformance/guarded.json'), 'utf8'),
  ).entries
  const { rows, problems } = parseParityMap(text)
  const usage = new Map<string, { ported: number; total: number }>()
  for (const row of rows) {
    const [, pkg = '', , folder = ''] = row.file.split('/')
    if (!WAVE_1.includes(pkg) || (pkg === 'testing' && row.wave !== 'wave 1')) continue
    if (awaiting[row.file] !== undefined) continue
    for (const gap of row.gaps) {
      if (gap.reason.startsWith('pending')) problems.push(`${row.file}: "${gap.title}" is pending`)
      if (STRICT.includes(folder) && !gap.reason.startsWith('divergence')) {
        problems.push(`${row.file}: "${gap.title}" is neither ported nor a divergence`)
      }
      if (folder === 'usage' && !gap.reason.startsWith('ts-only: ')) {
        problems.push(`${row.file}: "${gap.title}" is a usage entry neither ported nor ts-only`)
      }
      if (guarded.some((entry) => entry.file === row.file && entry.title === gap.title)) {
        problems.push(`${row.file}: guarded "${gap.title}" is not ported`)
      }
    }
    if (folder === 'usage') {
      const counts = usage.get(pkg) ?? { ported: 0, total: 0 }
      usage.set(pkg, { ported: counts.ported + row.ported, total: counts.total + row.total })
    }
  }
  for (const [pkg, { ported, total }] of usage) {
    if (ported < 0.9 * total) problems.push(`${pkg}: ${ported} of ${total} usage entries ported`)
  }
  return problems
}

describe('the wave-1 parity of the Python map', () => {
  it('FR-LANG13: given conformance/parity/python.md at the end of T11, when check-parity runs, then no wave-1 row holds a pending gap; every entry of the acceptance/, unit/, conformance/, contracts/ and endpoints/ folders of core, tools, provider-http and the wave-1 testing rows is ported or a divergence, and every guarded entry is ported; at least 90 % of the usage/ entries of each wave-1 package are ported, the rest ts-only with a reason', () => {
    const text = readFileSync(join(ROOT, 'conformance/parity/python.md'), 'utf8')
    expect(wave1Problems(text)).toEqual([])
    expect(Object.keys(AWAITING)).toEqual([
      'packages/core/test/usage/search-documents-through-a-vector-port.test.ts',
    ])
  })

  it('FR-LANG13: given a planted wave-1 row with a pending gap, a strict entry ts-only, a usage entry that is a divergence and a usage package under 90 %, when the thresholds are read, then each fails naming its row', () => {
    const map = [
      '| Reference file | Ported | Gaps |',
      '|---|---|---|',
      '| `packages/tools/test/acceptance/a.test.ts` | 0 / 2 | "one": pending T11<br>"two": ts-only: no |',
      '| `packages/tools/test/usage/b.test.ts` | 8 / 10 | "three": divergence D-1<br>"four": ts-only: Python has no such type |',
      '| `packages/hitl/test/usage/c.test.ts` | 0 / 1 | "five": pending T20 |',
      '',
    ].join('\n')
    expect(wave1Problems(map)).toEqual([
      'packages/tools/test/acceptance/a.test.ts: "one" is pending',
      'packages/tools/test/acceptance/a.test.ts: "one" is neither ported nor a divergence',
      'packages/tools/test/acceptance/a.test.ts: "two" is neither ported nor a divergence',
      'packages/tools/test/usage/b.test.ts: "three" is a usage entry neither ported nor ts-only',
      'tools: 8 of 10 usage entries ported',
    ])
  })
})

describe('the wave-1 parity of the Rust map', () => {
  it('FR-LANG25: given conformance/parity/rust.md at the end of T18, when check-parity runs, then no wave-1 row holds a pending gap; every entry of the acceptance/, unit/, conformance/, contracts/ and endpoints/ folders of core, tools, provider-http and the wave-1 testing rows is ported or a divergence, and every guarded entry is ported; at least 90 % of the usage/ entries of each wave-1 package are ported, the rest ts-only with a reason', () => {
    const text = readFileSync(join(ROOT, 'conformance/parity/rust.md'), 'utf8')
    expect(wave1Problems(text, {})).toEqual([])
  })

  it('FR-LANG25: given a planted Rust map whose tools usage entries are 23 of 26 ported, one gap a divergence, when the thresholds are read, then each fails naming its row', () => {
    const map = [
      '| Reference file | Ported | Gaps |',
      '|---|---|---|',
      '| `packages/tools/test/usage/a.test.ts` | 21 / 22 | "one": divergence D-7 |',
      '| `packages/tools/test/usage/b.test.ts` | 2 / 4 | "two": ts-only: a Rust type refuses it<br>"three": ts-only: no counterpart |',
      '',
    ].join('\n')
    expect(wave1Problems(map, {})).toEqual([
      'packages/tools/test/usage/a.test.ts: "one" is a usage entry neither ported nor ts-only',
      'tools: 23 of 26 usage entries ported',
    ])
  })
})

// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG31 and FR-LANG32 (ADR 0018, section 4): the thresholds of FR-LANG13 applied to the wave-2
// rows of a language's parity map (hitl, rag, evals, otel and the wave-2 rows of testing), with the
// counting rule the maintainer amended on 6 Dec: a usage entry whose gap is ts-only or a documented
// divergence (`divergence D-n`, which check-parity matches to a row of conformance/divergences.md)
// leaves the denominator of the ported share. check-parity checks the map's shape and that every
// cited D-n exists; this test reads the committed maps for the thresholds.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseParityMap, WAVE_2 } from '../lib/parity.ts'

const ROOT = join(import.meta.dirname, '..', '..')
const STRICT = ['acceptance', 'unit', 'conformance', 'contracts', 'endpoints']
const THRESHOLD = 0.9

type Share = { ported: number; counted: number }

/** Whether a gap leaves the usage denominator: ts-only, or a documented divergence. */
const uncounted = (reason: string): boolean =>
  reason.startsWith('ts-only: ') || /^divergence D-\d+$/.test(reason)

/** The wave-2 rows of a map: hitl, rag, evals, otel, and the testing rows marked wave 2. */
function wave2Rows(text: string) {
  const { rows } = parseParityMap(text)
  return rows.flatMap((row) => {
    const [, pkg = '', , folder = ''] = row.file.split('/')
    const wave2 = WAVE_2.includes(pkg) || (pkg === 'testing' && row.wave === 'wave 2')
    return wave2 ? [{ row, pkg, folder }] : []
  })
}

/** The usage share of each wave-2 package, the wave-2 rows of testing under `testing`. */
function wave2Usage(text: string): Map<string, Share> {
  const shares = new Map<string, Share>()
  for (const { row, pkg, folder } of wave2Rows(text)) {
    if (folder !== 'usage') continue
    const left = row.gaps.filter((gap) => uncounted(gap.reason)).length
    const { ported, counted } = shares.get(pkg) ?? { ported: 0, counted: 0 }
    shares.set(pkg, { ported: ported + row.ported, counted: counted + row.total - left })
  }
  return shares
}

/** The wave-2 problems of a parity map, each naming its row or package. */
function wave2Problems(text: string): string[] {
  const guarded: { file: string; title: string }[] = JSON.parse(
    readFileSync(join(ROOT, 'conformance/guarded.json'), 'utf8'),
  ).entries
  const problems: string[] = []
  for (const { row, folder } of wave2Rows(text)) {
    for (const gap of row.gaps) {
      const where = `${row.file}: "${gap.title}"`
      if (gap.reason.startsWith('pending')) problems.push(`${where} is pending`)
      if (STRICT.includes(folder) && !/^divergence D-\d+$/.test(gap.reason)) {
        problems.push(`${where} is neither ported nor a divergence`)
      }
      if (folder === 'usage' && !uncounted(gap.reason)) {
        problems.push(`${where} is a usage entry neither ported, ts-only nor a divergence`)
      }
      if (guarded.some((entry) => entry.file === row.file && entry.title === gap.title)) {
        problems.push(`${where}: guarded, not ported`)
      }
    }
  }
  for (const [pkg, { ported, counted }] of wave2Usage(text)) {
    if (ported < THRESHOLD * counted) {
      problems.push(`${pkg}: ${ported} of ${counted} counted usage entries ported`)
    }
  }
  return problems
}

describe('the wave-2 parity thresholds', () => {
  it('FR-LANG31: given conformance/parity/python.md, when the wave-2 thresholds are read, then no wave-2 row holds a pending gap, every strict entry is ported or a divergence, every guarded entry is ported, and at least 90 % of the counted usage entries of hitl, rag, evals, otel and the wave-2 testing rows are ported, ts-only and divergence gaps left out of the count', () => {
    const text = readFileSync(join(ROOT, 'conformance/parity/python.md'), 'utf8')
    expect(wave2Problems(text)).toEqual([])
    expect(Object.fromEntries(wave2Usage(text))).toEqual({
      evals: { ported: 41, counted: 41 },
      hitl: { ported: 60, counted: 60 },
      otel: { ported: 19, counted: 19 },
      rag: { ported: 29, counted: 29 },
      testing: { ported: 58, counted: 58 },
    })
  })

  it('FR-LANG32: given conformance/parity/rust.md, when the wave-2 thresholds are read, then they hold as for Python, and rag counts 26 of 26 usage entries, its three D-3 gaps left out', () => {
    const text = readFileSync(join(ROOT, 'conformance/parity/rust.md'), 'utf8')
    expect(wave2Problems(text)).toEqual([])
    expect(Object.fromEntries(wave2Usage(text))).toEqual({
      evals: { ported: 41, counted: 41 },
      hitl: { ported: 60, counted: 60 },
      otel: { ported: 19, counted: 19 },
      rag: { ported: 26, counted: 26 },
      testing: { ported: 57, counted: 57 },
    })
  })

  it('FR-LANG31: given a planted wave-2 map whose rag usage holds one pending gap, a gap of no known kind, a ts-only gap and a divergence gap, when the thresholds are read, then the pending and unknown gaps count against the share and each problem names its row', () => {
    const map = [
      '| Reference file | Ported | Gaps |',
      '|---|---|---|',
      '| `packages/rag/test/usage/a.test.ts` | 8 / 10 | "one": pending T20b<br>"two": divergence D-3 |',
      '| `packages/rag/test/usage/b.test.ts` | 8 / 10 | "three": ts-only: no such runtime<br>"four": unported |',
      '| `packages/hitl/test/unit/c.test.ts` | 0 / 1 | "five": ts-only: no |',
      '| `packages/testing/test/usage/d.test.ts` wave 1 | 0 / 1 | "six": pending T11 |',
      '',
    ].join('\n')
    expect(wave2Problems(map)).toEqual([
      'packages/rag/test/usage/a.test.ts: "one" is pending',
      'packages/rag/test/usage/a.test.ts: "one" is a usage entry neither ported, ts-only nor a divergence',
      'packages/rag/test/usage/b.test.ts: "four" is a usage entry neither ported, ts-only nor a divergence',
      'packages/hitl/test/unit/c.test.ts: "five" is neither ported nor a divergence',
      'rag: 16 of 18 counted usage entries ported',
    ])
    expect(Object.fromEntries(wave2Usage(map))).toEqual({ rag: { ported: 16, counted: 18 } })
  })

  it('FR-LANG32: given the Rust map with three ported rag usage entries turned into pending gaps, when the thresholds are read, then rag falls to 23 of 26 counted usage entries ported, under 90 %', () => {
    const text = readFileSync(join(ROOT, 'conformance/parity/rust.md'), 'utf8')
    const row = '| `packages/rag/test/usage/chunk-a-markdown-document.test.ts` | 5 / 5 | — |'
    expect(text).toContain(row)
    const planted = text.replace(
      row,
      '| `packages/rag/test/usage/chunk-a-markdown-document.test.ts` | 2 / 5 | "p1": pending T21b<br>"p2": pending T21b<br>"p3": pending T21b |',
    )
    const where = 'packages/rag/test/usage/chunk-a-markdown-document.test.ts'
    expect(wave2Problems(planted)).toEqual([
      ...['p1', 'p2', 'p3'].flatMap((title) => [
        `${where}: "${title}" is pending`,
        `${where}: "${title}" is a usage entry neither ported, ts-only nor a divergence`,
      ]),
      'rag: 23 of 26 counted usage entries ported',
    ])
  })
})

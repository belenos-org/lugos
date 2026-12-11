// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG31 and FR-LANG32 (ADR 0018, section 4): the thresholds of FR-LANG13 applied to the wave-2
// rows of a language's parity map (hitl, rag, evals, otel and the wave-2 rows of testing), with the
// counting rule the maintainer amended on 6 Dec: a usage entry whose gap is ts-only or a documented
// divergence (`divergence D-n`, which check-parity matches to a row of conformance/divergences.md)
// leaves the denominator of the ported share (`waveThresholds` in scripts/lib/parity.ts, the
// rule of both waves). check-parity checks the map's shape and that every
// cited D-n exists; this test reads the committed maps for the thresholds.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { REPOSITORY, referenceFile } from '../lib/layout.ts'
import { type GuardedEntry, waveThresholds } from '../lib/parity.ts'
import { metaPath, readPin, readPinRecord } from '../lib/pin.ts'

const ROOT = join(import.meta.dirname, '..', '..')
const GUARDED: GuardedEntry[] = JSON.parse(
  readFileSync(join(ROOT, 'conformance/guarded.json'), 'utf8'),
).entries

/**
 * Whether the pin is the first one, whose record keeps its meta in a sibling file. The usage
 * counts below mirror the maps at the pin: the first pin's, then those of the M16 pin move, which
 * added a rag and three testing usage entries (amended in M16 T12).
 */
const firstPin = () => existsSync(referenceFile(REPOSITORY, metaPath(readPin(REPOSITORY))))

/**
 * Whether the pin's record holds the reference usage tests of the lugos-9tm window, which the pin
 * move of lugos-9tm.19 brought into the spec suite with their Python and Rust ports: otel gains
 * find-the-failed-model-call-in-spans, testing check-an-agent-wrapper-with-the-run-handle-contract
 * (a D-5 divergence in Rust) and keep-credentials-out-of-cassette-urls (amended in lugos-9tm.19).
 */
const after9tm = () =>
  readPinRecord(REPOSITORY, readPin(REPOSITORY)).files[
    'packages/otel/test/usage/find-the-failed-model-call-in-spans.test.ts'
  ] !== undefined

/** The wave-2 problems of a parity map, each naming its row or package. */
const wave2Problems = (text: string): string[] => waveThresholds(text, 2, GUARDED).problems

/** The usage share of each wave-2 package, the wave-2 rows of testing under `testing`. */
const wave2Usage = (text: string) => waveThresholds(text, 2, GUARDED).shares

describe('the wave-2 parity thresholds', () => {
  it('FR-LANG31: given conformance/parity/python.md, when the wave-2 thresholds are read, then no wave-2 row holds a pending gap, every strict entry is ported or a divergence, every guarded entry is ported, and at least 90 % of the counted usage entries of hitl, rag, evals, otel and the wave-2 testing rows are ported, ts-only and divergence gaps left out of the count', () => {
    const text = readFileSync(join(ROOT, 'conformance/parity/python.md'), 'utf8')
    expect(wave2Problems(text)).toEqual([])
    expect(Object.fromEntries(wave2Usage(text))).toEqual({
      evals: { ported: 41, counted: 41 },
      // The two `opaque fields:` cases of keep-runs-and-approvals-per-tenant, divergence D-19
      // before M18, are ported with the generic store shapes (amended in M18 T5a, ADR 0021 §12 Q4;
      // decisions, 7 Dec, "Maintainer: M18 approved"). Rust's count follows in M18 T8a.
      hitl: { ported: 62, counted: 62 },
      otel: after9tm() ? { ported: 20, counted: 20 } : { ported: 19, counted: 19 },
      rag: firstPin() ? { ported: 29, counted: 29 } : { ported: 30, counted: 30 },
      testing: firstPin()
        ? { ported: 58, counted: 58 }
        : after9tm()
          ? { ported: 74, counted: 74 }
          : { ported: 61, counted: 61 },
    })
  })

  it('FR-LANG32: given conformance/parity/rust.md, when the wave-2 thresholds are read, then they hold as for Python, and rag counts 26 of 26 usage entries, its three D-3 gaps left out', () => {
    const text = readFileSync(join(ROOT, 'conformance/parity/rust.md'), 'utf8')
    expect(wave2Problems(text)).toEqual([])
    expect(Object.fromEntries(wave2Usage(text))).toEqual({
      evals: { ported: 41, counted: 41 },
      hitl: { ported: 62, counted: 62 },
      otel: after9tm() ? { ported: 20, counted: 20 } : { ported: 19, counted: 19 },
      rag: firstPin() ? { ported: 26, counted: 26 } : { ported: 27, counted: 27 },
      testing: firstPin()
        ? { ported: 57, counted: 57 }
        : after9tm()
          ? { ported: 62, counted: 62 }
          : { ported: 60, counted: 60 },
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
      firstPin()
        ? 'rag: 23 of 26 counted usage entries ported'
        : 'rag: 24 of 27 counted usage entries ported',
    ])
  })
})

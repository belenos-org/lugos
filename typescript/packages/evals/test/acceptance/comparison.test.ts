// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-EVL16: comparing two reports (ADR 0014, section 8), with the reference values of ADR 0014,
// section 7, and a bootstrap worked by hand, written here as constants.
import { LugosConfigError } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import {
  compareReports,
  formatComparison,
  type GoldenSetReport,
  type ScoreResult,
} from '../../src/index.ts'

// Reference value of ADR 0014, section 7: m+ = 1, m− = 7.
const SIGN_TEST_1_7 = 0.0703125

function report(scores: Record<string, Record<string, ScoreResult>>): GoldenSetReport {
  const results = Object.entries(scores).map(([caseId, byScorer]) => ({ caseId, scores: byScorer }))
  // compareReports reads only the per-case scores, so the summaries can stay empty here.
  return { cases: results.length, scorers: {}, results }
}

describe('FR-EVL16', () => {
  it('FR-EVL16: given two reports with paired, unpaired and tied cases, when compareReports runs, then the mean differences, improved and regressed cases, unpaired ids and sign-test p equal the reference values, the bootstrap interval comes only with random and resamples and repeats with the same sequence, and formatComparison is deterministic', () => {
    const base: Record<string, Record<string, ScoreResult>> = {
      up: { quality: { score: 0 } },
      tie: { quality: { score: 1 } },
      'only-base': { quality: { score: 1 } },
      'not-scored': { quality: { score: 1 }, old: { score: 1 } },
    }
    const candidate: Record<string, Record<string, ScoreResult>> = {
      up: { quality: { score: 1 } },
      tie: { quality: { score: 1 } },
      'only-candidate': { quality: { score: 0 } },
      'not-scored': {
        quality: { notScored: 'judge failed', code: 'judge_failed' },
        fresh: { score: 1 },
      },
    }
    for (let index = 1; index <= 7; index += 1) {
      base[`down-${index}`] = { quality: { score: 1 } }
      candidate[`down-${index}`] = { quality: { score: 0.5 } }
    }

    const comparison = compareReports(report(base), report(candidate))

    const quality = comparison.scorers.quality
    // 9 pairs: one +1, seven −0.5 and one tie.
    expect(quality?.pairs).toBe(9)
    expect(quality?.meanDifference).toBeCloseTo(-2.5 / 9, 12)
    expect(quality?.improved).toEqual(['up'])
    expect(quality?.regressed).toEqual(Array.from({ length: 7 }, (_, index) => `down-${index + 1}`))
    expect(quality?.signTestP).toBeCloseTo(SIGN_TEST_1_7, 12)
    expect(quality).not.toHaveProperty('interval')
    expect(comparison.unpaired).toEqual({
      cases: { base: ['only-base'], candidate: ['only-candidate'] },
      scorers: { base: ['old'], candidate: ['fresh'] },
    })
    expect(formatComparison(comparison)).toBe(
      formatComparison(compareReports(report(base), report(candidate))),
    )
    expect(formatComparison(comparison)).toContain('| quality | 9 | -0.278 | 1 | 7 | 0.0703 | — |')

    // A scorer name cannot break the table.
    const piped = compareReports(
      report({ a: { 'x|y': { score: 0 } } }),
      report({ a: { 'x|y': { score: 1 } } }),
    )
    expect(formatComparison(piped)).toContain('| x\\|y | 1 |')

    // The bootstrap, worked by hand: differences [+1, −0.5, 0] in base order; B = 4 resamples of
    // 3 draws, index floor(r × 3). The draws pick (0,0,0), (1,1,1), (2,2,2) and (0,1,2): means
    // 1, −0.5, 0 and 1/6, sorted −0.5, 0, 1/6, 1. At level 0.5 the nearest ranks are
    // ⌈4 × 0.25⌉ = 1 and ⌈4 × 0.75⌉ = 3: the interval is [−0.5, 1/6].
    const small = {
      base: report({ a: { q: { score: 0 } }, b: { q: { score: 1 } }, c: { q: { score: 1 } } }),
      candidate: report({
        a: { q: { score: 1 } },
        b: { q: { score: 0.5 } },
        c: { q: { score: 1 } },
      }),
    }
    const draws = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0, 0.5, 0.99]
    const sequence = () => {
      let next = 0
      return () => draws[next++ % draws.length] ?? 0
    }
    const options = { random: sequence(), resamples: 4, level: 0.5 }

    const first = compareReports(small.base, small.candidate, options)
    const again = compareReports(small.base, small.candidate, { ...options, random: sequence() })

    expect(first.scorers.q?.interval?.[0]).toBeCloseTo(-0.5, 12)
    expect(first.scorers.q?.interval?.[1]).toBeCloseTo(1 / 6, 12)
    expect(again).toStrictEqual(first)
    expect(() =>
      compareReports(small.base, small.candidate, { random: () => 1, resamples: 4 }),
    ).toThrow(LugosConfigError)
    for (const bad of [
      { resamples: 0 },
      { resamples: 2.5 },
      { level: 0 },
      { level: 1 },
      { level: 5 },
    ]) {
      expect(() =>
        compareReports(small.base, small.candidate, { random: () => 0, resamples: 4, ...bad }),
      ).toThrow(LugosConfigError)
    }

    // A balanced comparison of many cases stays at p = 1: no underflow to 0 past 1,074 pairs.
    const many = (up: number, down: number) => {
      const before: Record<string, Record<string, ScoreResult>> = {}
      const after: Record<string, Record<string, ScoreResult>> = {}
      for (let index = 0; index < up + down; index += 1) {
        before[`c${index}`] = { q: { score: index < up ? 0 : 1 } }
        after[`c${index}`] = { q: { score: index < up ? 1 : 0 } }
      }
      return compareReports(report(before), report(after)).scorers.q?.signTestP
    }
    expect(many(550, 550)).toBe(1)
    expect(many(1000, 1100)).toBeGreaterThan(0.01)
    expect(many(0, 2000)).toBe(0)
  })
})

// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Comparing two golden-set reports (ADR 0014, section 8): cases paired by id and scorers by name,
// an exact sign test, and a bootstrap interval only with the caller's randomness.
import { LugosConfigError } from '@lugos/core'
import { cell } from './markdown.ts'
import { byName, type GoldenSetReport } from './report.ts'

/**
 * One scorer over the cases scored in both reports: the mean difference (candidate − base), the
 * cases improved and regressed, the two-sided sign-test p-value and, on request, an interval.
 */
export type ScorerComparison = {
  readonly pairs: number
  readonly meanDifference: number | null
  readonly improved: readonly string[]
  readonly regressed: readonly string[]
  readonly signTestP: number
  readonly interval?: readonly [number, number]
}

/** Ids or names found in the base report only, and in the candidate only. */
export type Unpaired = { readonly base: readonly string[]; readonly candidate: readonly string[] }

/** The comparison per scorer, and the case ids and scorer names found in one report only. */
export type ReportComparison = {
  readonly scorers: { readonly [scorer: string]: ScorerComparison }
  readonly unpaired: { readonly cases: Unpaired; readonly scorers: Unpaired }
}

/** `random` returns values in [0, 1); with `resamples`, it gives a bootstrap interval at `level`. */
export type CompareOptions = {
  readonly random?: () => number
  readonly resamples?: number
  readonly level?: number
}

const mean = (values: readonly number[]) => values.reduce((sum, x) => sum + x, 0) / values.length

/** p = min(1, 2 · Σ_{i ≤ min(m+, m−)} C(m, i) / 2^m), and 1 with no discordant case. */
// The terms are summed in log space: 0.5 ** m underflows to 0 past m = 1,074.
function signTest(up: number, down: number): number {
  const m = up + down
  let log = -m * Math.LN2
  let tail = 0
  for (let i = 0; i <= Math.min(up, down); i += 1) {
    tail += Math.exp(log)
    log += Math.log((m - i) / (i + 1))
  }
  return m === 0 ? 1 : Math.min(1, 2 * tail)
}

/** The nearest-rank percentile interval of `resamples` bootstrap means of `differences`. */
function bootstrap(
  differences: readonly number[],
  random: () => number,
  resamples: number,
  level: number,
) {
  const means = Array.from({ length: resamples }, () =>
    mean(
      differences.map(() => {
        const r = random()
        if (!(r >= 0 && r < 1)) throw new LugosConfigError(`random returned ${r}, outside [0, 1)`)
        return differences[Math.floor(r * differences.length)] ?? 0
      }),
    ),
  ).sort((a, b) => a - b)
  const rank = (share: number) =>
    means[Math.min(Math.max(Math.ceil(resamples * share), 1), resamples) - 1] ?? 0
  return [rank((1 - level) / 2), rank((1 + level) / 2)] as const
}

/** The keys of `base` missing from `candidate`, and the other way round. */
function sides(base: ReadonlySet<string>, candidate: ReadonlySet<string>): Unpaired {
  return {
    base: [...base].filter((k) => !candidate.has(k)),
    candidate: [...candidate].filter((k) => !base.has(k)),
  }
}

/** Compares `candidate` with `base`; with trials, the case scores are the case means. */
export function compareReports(
  base: GoldenSetReport,
  candidate: GoldenSetReport,
  options: CompareOptions = {},
): ReportComparison {
  const { resamples = 1, level = 0.95 } = options
  if (!Number.isInteger(resamples) || resamples < 1 || !(level > 0 && level < 1)) {
    throw new LugosConfigError(`resamples must be a positive integer and level in (0, 1)`)
  }
  const theirs = new Map(candidate.results.map((result) => [result.caseId, result.scores]))
  const names = (report: GoldenSetReport) =>
    new Set(report.results.flatMap((r) => Object.keys(r.scores)))
  const [baseNames, candidateNames] = [names(base), names(candidate)]
  const scorers: Record<string, ScorerComparison> = {}
  for (const scorer of [...baseNames].filter((name) => candidateNames.has(name)).sort()) {
    const differences: number[] = []
    const improved: string[] = []
    const regressed: string[] = []
    for (const { caseId, scores } of base.results) {
      const [before, after] = [scores[scorer], theirs.get(caseId)?.[scorer]]
      if (!before || !after || !('score' in before) || !('score' in after)) continue
      const difference = after.score - before.score
      differences.push(difference)
      if (difference > 0) improved.push(caseId)
      if (difference < 0) regressed.push(caseId)
    }
    const { random, resamples } = options
    const interval =
      random && resamples && differences.length > 0
        ? bootstrap(differences, random, resamples, options.level ?? 0.95)
        : undefined
    scorers[scorer] = {
      pairs: differences.length,
      meanDifference: differences.length === 0 ? null : mean(differences),
      improved,
      regressed,
      signTestP: signTest(improved.length, regressed.length),
      ...(interval && { interval }),
    }
  }
  const caseIds = (report: GoldenSetReport) => new Set(report.results.map((r) => r.caseId))
  const unpaired = {
    cases: sides(caseIds(base), caseIds(candidate)),
    scorers: sides(baseNames, candidateNames),
  }
  return { scorers, unpaired }
}

const decimals = (value: number | null, digits: number) =>
  value === null ? '—' : value.toFixed(digits)

/** Renders a comparison as Markdown: one row per scorer, sorted by name, then the unpaired ids. */
export function formatComparison(comparison: ReportComparison): string {
  return [
    '# Report comparison',
    '',
    '| Scorer | Pairs | Mean difference | Improved | Regressed | Sign test p | Interval |',
    '| --- | ---: | ---: | ---: | ---: | ---: | --- |',
    ...byName(comparison.scorers).map(([name, c]) => {
      const interval = c.interval
        ? `[${decimals(c.interval[0], 3)}, ${decimals(c.interval[1], 3)}]`
        : '—'
      const cells = [
        cell(name),
        c.pairs,
        decimals(c.meanDifference, 3),
        c.improved.length,
        c.regressed.length,
      ]
      return `| ${[...cells, decimals(c.signTestP, 4), interval].join(' | ')} |`
    }),
    '',
    ...(['cases', 'scorers'] as const).map((what) => {
      const { base, candidate } = comparison.unpaired[what]
      return `Unpaired ${what}: base ${base.join(', ') || 'none'}; candidate ${candidate.join(', ') || 'none'}.`
    }),
    '',
  ].join('\n')
}

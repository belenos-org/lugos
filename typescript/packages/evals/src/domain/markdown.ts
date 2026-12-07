// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Renders a golden-set report as Markdown (ADR 0007, section 5). The output depends only on the
// report's values: scorers sorted by name, cases in the report's order, no time, no environment.
import { byName, type GoldenSetReport } from './report.ts'
import type { ScoreResult } from './score.ts'

/** A table cell: pipes are escaped and line breaks folded, so a value cannot break the table. */
export function cell(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/\s*[\r\n]+\s*/g, ' ')
}

function row(cells: readonly string[]): string {
  return `| ${cells.join(' | ')} |`
}

function score(result: ScoreResult | undefined): string {
  return result !== undefined && 'score' in result ? result.score.toFixed(3) : 'not scored'
}

/**
 * Renders `report` as Markdown: the case count, one row per scorer with its mean (three
 * decimals, `no scored case` when none), scored and not-scored counts, then one row per case,
 * then, when the report has summaries, one row per summary scorer.
 */
export function formatReport(report: GoldenSetReport): string {
  const scorers = byName(report.scorers)
  const names = scorers.map(([name]) => name)
  return [
    '# Golden-set report',
    '',
    `Cases: ${report.cases}`,
    '',
    '## Scorers',
    '',
    row(['Scorer', 'Mean', 'Scored', 'Not scored']),
    row(['---', '---:', '---:', '---:']),
    ...scorers.map(([name, { mean, scored, notScored }]) =>
      row([
        cell(name),
        mean === null ? 'no scored case' : mean.toFixed(3),
        `${scored}`,
        `${notScored}`,
      ]),
    ),
    '',
    '## Cases',
    '',
    row(['Case', ...names.map(cell)]),
    row(['---', ...names.map(() => '---:')]),
    ...report.results.map(({ caseId, scores }) =>
      row([cell(caseId), ...names.map((name) => score(scores[name]))]),
    ),
    ...(report.summaries === undefined
      ? []
      : [
          '',
          '## Summaries',
          '',
          row(['Summary', 'Score']),
          row(['---', '---:']),
          ...byName(report.summaries).map(([name, result]) => row([cell(name), score(result)])),
        ]),
    '',
  ].join('\n')
}

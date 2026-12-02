// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: render a golden-set report as a Markdown table, for a pull request or a job summary.
// The guide prints one (docs/guides/evals.md, "A complete program"); this file shows the exact
// bytes, which stay the same for the same report, and the cells a hostile case id cannot break.
import { formatReport, type GoldenSetReport } from '@lugos/evals'
import { describe, expect, it } from 'vitest'

describe('render a report as Markdown', () => {
  it("FR-EV2: given a GoldenSetReport with two scorers, scored and not-scored cases, and means with long decimals; a copy whose scorer keys were inserted in the other order, when formatReport renders the report twice and the copy once, then the three outputs are byte-identical and equal the expected Markdown: scorers by name, cases in the report's order, means with three decimals, not-scored cases counted apart, no date", () => {
    // A report as runGoldenSet returns it, or as read back from a stored JSON artefact.
    const report: GoldenSetReport = {
      cases: 3,
      scorers: {
        citationsInContext: { mean: (1 / 3 + 1) / 2, scored: 2, notScored: 1 },
        abstainedCorrectly: { mean: 1 / 3, scored: 3, notScored: 0 },
      },
      results: [
        {
          caseId: 'q2',
          scores: { citationsInContext: { score: 1 / 3 }, abstainedCorrectly: { score: 1 } },
        },
        {
          caseId: 'q1',
          scores: { citationsInContext: { score: 1 }, abstainedCorrectly: { score: 0 } },
        },
        {
          caseId: 'q3',
          scores: {
            citationsInContext: { notScored: 'no citation' },
            abstainedCorrectly: { score: 0 },
          },
        },
      ],
    }
    // The same report built in another order, as another run of the same code may produce it.
    const copy: GoldenSetReport = {
      cases: 3,
      scorers: {
        abstainedCorrectly: { mean: 1 / 3, scored: 3, notScored: 0 },
        citationsInContext: { mean: (1 / 3 + 1) / 2, scored: 2, notScored: 1 },
      },
      results: [
        {
          caseId: 'q2',
          scores: { abstainedCorrectly: { score: 1 }, citationsInContext: { score: 1 / 3 } },
        },
        {
          caseId: 'q1',
          scores: { abstainedCorrectly: { score: 0 }, citationsInContext: { score: 1 } },
        },
        {
          caseId: 'q3',
          scores: {
            abstainedCorrectly: { score: 0 },
            citationsInContext: { notScored: 'no citation' },
          },
        },
      ],
    }

    const outputs = [formatReport(report), formatReport(report), formatReport(copy)]

    expect(outputs[1]).toBe(outputs[0])
    expect(outputs[2]).toBe(outputs[0])
    expect(outputs[0]).toBe(
      [
        '# Golden-set report',
        '',
        'Cases: 3',
        '',
        '## Scorers',
        '',
        '| Scorer | Mean | Scored | Not scored |',
        '| --- | ---: | ---: | ---: |',
        '| abstainedCorrectly | 0.333 | 3 | 0 |',
        '| citationsInContext | 0.667 | 2 | 1 |',
        '',
        '## Cases',
        '',
        '| Case | abstainedCorrectly | citationsInContext |',
        '| --- | ---: | ---: |',
        '| q2 | 1.000 | 0.333 |',
        '| q1 | 0.000 | 1.000 |',
        '| q3 | 0.000 | not scored |',
        '',
      ].join('\n'),
    )
  })

  it('given a scorer with no scored case and a case id holding a backslash, a pipe and a line break, when formatReport renders the report, then the scorer reads "no scored case" and the id is escaped (a backslash doubled, a pipe escaped, a line break folded) so the table keeps its shape', () => {
    const report: GoldenSetReport = {
      cases: 1,
      scorers: { 'judge|v2': { mean: null, scored: 0, notScored: 1 } },
      results: [
        { caseId: 'q\\|1\nsecond line', scores: { 'judge|v2': { notScored: 'no judge model' } } },
      ],
    }

    expect(formatReport(report)).toBe(
      [
        '# Golden-set report',
        '',
        'Cases: 1',
        '',
        '## Scorers',
        '',
        '| Scorer | Mean | Scored | Not scored |',
        '| --- | ---: | ---: | ---: |',
        '| judge\\|v2 | no scored case | 0 | 1 |',
        '',
        '## Cases',
        '',
        '| Case | judge\\|v2 |',
        '| --- | ---: |',
        '| q\\\\\\|1 second line | not scored |',
        '',
      ].join('\n'),
    )
  })
})

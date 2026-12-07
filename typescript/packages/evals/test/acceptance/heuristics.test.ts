// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-EVL22: the heuristic scorers (ADR 0014, section 10), each against `case.expected.output`.
import type { AgentEvent, JsonValue } from '@lugos/core'
import { hashEmbedder } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import {
  type EvalCase,
  embeddingSimilarity,
  exactMatch,
  includes,
  jsonMatch,
  regexMatch,
  type ScoreResult,
  type Scorer,
} from '../../src/index.ts'

function score(
  scorer: Scorer,
  expected: JsonValue | undefined,
  output: unknown,
): Promise<ScoreResult> {
  const testCase: EvalCase =
    expected === undefined ? { id: 'q' } : { id: 'q', expected: { output: expected } }
  const events: AgentEvent[] = [
    { type: 'run.started', runId: 'r', agent: 'a' },
    { type: 'run.finished', stopReason: 'end', output },
  ]
  return scorer.score({
    case: testCase,
    events,
    result: { stopReason: 'end', output, usage: { inputTokens: 0, outputTokens: 0 } },
  })
}

const value = async (scorer: Scorer, expected: JsonValue | undefined, output: unknown) => {
  const result = await score(scorer, expected, output)
  return 'score' in result ? result.score : (result.code ?? 'not_applicable')
}

describe('FR-EVL22', () => {
  it('FR-EVL22: given exactMatch, includes, jsonMatch with ignored keys, regexMatch and embeddingSimilarity on hashEmbedder, when cases are scored, then the expected scores hold, and a case without expected.output or a zero vector is not scored', async () => {
    expect(await value(exactMatch(), 'Within 14 days.', 'Within 14 days.')).toBe(1)
    expect(await value(exactMatch(), 'Within 14 days.', 'within 14 days.')).toBe(0)
    expect(await value(exactMatch(), { a: 1, b: [2] }, { b: [2], a: 1 })).toBe(1)

    expect(await value(includes(), '14 days', 'Refunds take 14 days.')).toBe(1)
    expect(await value(includes(), '14 days', 'Refunds take two weeks.')).toBe(0)

    const ignoring = jsonMatch({ ignore: ['id', 'at'] })
    const expected = { order: { id: 'x', total: 30, lines: [{ sku: 'A', at: 1 }] } }
    expect(
      await value(ignoring, expected, {
        order: { id: 'y', total: 30, lines: [{ sku: 'A', at: 2 }] },
      }),
    ).toBe(1)
    expect(
      await value(
        ignoring,
        expected,
        JSON.stringify({ order: { total: 30, lines: [{ sku: 'A' }] } }),
      ),
    ).toBe(1)
    expect(
      await value(ignoring, expected, { order: { id: 'x', total: 31, lines: [{ sku: 'A' }] } }),
    ).toBe(0)
    expect(await value(jsonMatch(), expected, 'not json')).toBe(0)

    expect(await value(regexMatch(), '^Within \\d+ days\\.$', 'Within 14 days.')).toBe(1)
    expect(await value(regexMatch(), '^Within \\d+ days\\.$', 'In 14 days.')).toBe(0)

    const similar = embeddingSimilarity({ embedder: hashEmbedder({ dimensions: 64 }) })
    expect(
      await value(similar, 'refunds within fourteen days', 'refunds within fourteen days'),
    ).toBeCloseTo(1, 9)
    const related = await value(
      similar,
      'refunds within fourteen days',
      'refunds take fourteen days',
    )
    expect(related).toBeGreaterThan(0)
    expect(related).toBeLessThan(1)

    for (const scorer of [exactMatch(), includes(), jsonMatch(), regexMatch(), similar]) {
      expect(await value(scorer, undefined, 'anything')).toBe('not_applicable')
    }
    // A text without tokens embeds to a zero vector: no angle, so not scored.
    expect(await value(similar, 'refunds', '...')).toBe('not_applicable')
  })
})

// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import { describe, expect, it } from 'vitest'
import type { Budget } from '../../src/domain/budget.ts'
import { outputAllowance } from '../../src/domain/budget.ts'
import type { Usage } from '../../src/domain/usage.ts'

const nothing: Usage = { inputTokens: 0, outputTokens: 0 }

describe('outputAllowance', () => {
  it.each([
    ['no limit', { maxSteps: 1 }, nothing, 100, Infinity],
    ['remaining output tokens', { maxSteps: 1, maxOutputTokens: 100 }, used(0, 60), 100, 40],
    ['spent output tokens', { maxSteps: 1, maxOutputTokens: 100 }, used(0, 100), 100, 0],
    ['overspent output tokens', { maxSteps: 1, maxOutputTokens: 10 }, used(0, 12), 1, -2],
    ['input that fits exactly', { maxSteps: 1, maxInputTokens: 150 }, used(50, 0), 100, Infinity],
    ['input one token over', { maxSteps: 1, maxInputTokens: 150 }, used(51, 0), 100, 0],
  ] satisfies [string, Budget, Usage, number, number][])(
    '%s',
    (_, budget, usage, bound, expected) => {
      expect(outputAllowance(budget, usage, bound)).toBe(expected)
    },
  )
})

function used(inputTokens: number, outputTokens: number): Usage {
  return { inputTokens, outputTokens }
}

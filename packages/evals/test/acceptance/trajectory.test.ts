// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-EVL6: the trajectory decision table of the M11 specification (plan.md), one test per row,
// scored by trajectoryMatch through the package's entry point (ADR 0014, section 4).
import type { AgentEvent, JsonValue } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import {
  type EvalCase,
  type ScoreResult,
  type TrajectoryEntry,
  trajectoryMatch,
} from '../../src/index.ts'

type Call = { readonly name: string; readonly input: string }

/** `a(1)` as an expected entry: the tool name and its parsed arguments. */
const e = (name: string, input: JsonValue): TrajectoryEntry => ({ name, input })
/** `a(1)` as an actual tool call: the arguments as the model sent them, JSON text. */
const c = (name: string, input: JsonValue): Call => ({ name, input: JSON.stringify(input) })

function score(
  options: Parameters<typeof trajectoryMatch>[0],
  expected: readonly TrajectoryEntry[] | undefined,
  actual: readonly Call[],
): Promise<ScoreResult> {
  const events: AgentEvent[] = [
    { type: 'run.started', runId: 'r', agent: 'a' },
    ...actual.map(
      (call, index): AgentEvent => ({ type: 'tool.call', call: { callId: `c${index}`, ...call } }),
    ),
    { type: 'run.finished', stopReason: 'end', output: 'done' },
  ]
  const testCase: EvalCase =
    expected === undefined ? { id: 'case' } : { id: 'case', expected: { trajectory: expected } }
  return trajectoryMatch(options).score({
    case: testCase,
    events,
    result: { stopReason: 'end', output: 'done', usage: { inputTokens: 0, outputTokens: 0 } },
  })
}

const isObject = (value: JsonValue): value is { readonly [key: string]: JsonValue } =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

type Row = readonly [
  number,
  Parameters<typeof trajectoryMatch>[0],
  readonly TrajectoryEntry[],
  readonly Call[],
  0 | 1,
]

const rows: readonly Row[] = [
  [1, { order: 'same' }, [e('a', 1), e('b', 2)], [c('a', 1), c('b', 2)], 1],
  [2, { order: 'same' }, [e('a', 1), e('b', 2)], [c('b', 2), c('a', 1)], 0],
  [3, { order: 'anyOrder' }, [e('a', 1), e('b', 2)], [c('b', 2), c('a', 1)], 1],
  [4, { order: 'anyOrder' }, [e('a', 1)], [c('a', 1), c('a', 1)], 0],
  [5, { order: 'includes' }, [e('a', 1)], [c('c', {}), c('a', 1), c('d', {})], 1],
  [6, { order: 'includes' }, [e('a', 1), e('a', 1)], [c('a', 1)], 0],
  [7, { order: 'onlyExpected' }, [e('a', 1), e('b', 2)], [c('a', 1)], 1],
  [8, { order: 'onlyExpected' }, [e('a', 1)], [c('a', 1), c('c', {})], 0],
  [9, { order: 'same', args: 'ignore' }, [e('a', 1)], [c('a', 9)], 1],
  [10, { order: 'same', args: 'partial' }, [e('a', { x: 1 })], [c('a', { x: 1, y: 2 })], 1],
  [11, { order: 'same', args: 'partial' }, [e('a', { x: [1] })], [c('a', { x: [1, 2] })], 0],
  [
    12,
    { order: 'includes', args: 'partial' },
    [e('a', { x: 1 }), e('a', { y: 2 })],
    [c('a', { x: 1, y: 2 }), c('a', { x: 1 })],
    1,
  ],
  [13, { order: 'same' }, [{ name: 'a', raw: 'abc' }], [c('a', 'abc')], 0],
  [
    14,
    { order: 'same', tools: { a: 'ignore' } },
    [e('a', 1), e('b', 2)],
    [c('a', 9), c('b', 2)],
    1,
  ],
  [
    15,
    {
      order: 'same',
      tools: {
        a: (actual, expected) =>
          isObject(actual) && isObject(expected) && actual.id === expected.id,
      },
    },
    [e('a', { id: 1, t: 2 })],
    [c('a', { id: 1, t: 3 })],
    1,
  ],
  [
    16,
    { order: 'same', args: 'partial' },
    [e('a', { o: { x: 1 } })],
    [c('a', { o: { x: 1, y: 2 } })],
    1,
  ],
  [17, { order: 'onlyExpected' }, [e('a', 1)], [c('a', 1), c('a', 1)], 0],
  [18, { order: 'same' }, [], [], 1],
]

describe('FR-EVL6', () => {
  for (const [row, options, expected, actual, value] of rows) {
    it(`FR-EVL6: given row ${row} of the trajectory decision table, when trajectoryMatch scores it, then the score is ${value}`, async () => {
      expect(await score(options, expected, actual)).toStrictEqual({ score: value })
    })
  }

  it('FR-EVL6: given a case without an expected trajectory, when trajectoryMatch scores it, then it is not scored with code not_applicable, while an override still wins over the global mode', async () => {
    const missing = await score({ order: 'same' }, undefined, [c('a', 1)])

    expect(missing).toMatchObject({ code: 'not_applicable' })
    expect('notScored' in missing).toBe(true)
    // Row 14 again with the global mode the override replaces: exact alone would give 0.
    expect(await score({ order: 'same' }, [e('a', 1)], [c('a', 9)])).toStrictEqual({ score: 0 })
    expect(
      await score(
        { order: 'same', args: 'ignore', tools: { a: 'exact' } },
        [e('a', 1)],
        [c('a', 9)],
      ),
    ).toStrictEqual({ score: 0 })
  })
})

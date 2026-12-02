// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: read the cases of a golden set from a JSONL file versioned with the application.
// The guide runs a dataset through a whole golden set (docs/guides/evals.md, "A complete program");
// this file shows what readCases keeps, and the errors a hand-edited dataset meets.
import { LugosConfigError } from '@lugos/core'
import { type EvalCase, type JsonCase, readCases } from '@lugos/evals'
import { describe, expect, expectTypeOf, it } from 'vitest'

describe('read a golden set from JSONL', () => {
  it('FR-EV1: given JSONL text with three cases, a blank line and a trailing newline; texts with a line that is not JSON, a line holding an array, a case without a string id, and a repeated id, when readCases reads each, then the first gives the three cases in file order; each other throws LugosConfigError naming the line number', () => {
    // In an application: `const text = await readFile('golden-set.jsonl', 'utf8')`.
    const text = [
      '{"id":"refund-delay","question":"When are refunds paid?","shouldAbstain":false,"tags":["billing"]}',
      '{"id":"office-cat","question":"Which colour is the office cat?"}',
      '',
      '{"id":"opening-hours","question":"When do you open?","shouldAbstain":true}',
      '',
    ].join('\n')

    const cases = readCases(text)

    // File order is kept, and every other field of a line travels with its case.
    expect(cases).toEqual([
      {
        id: 'refund-delay',
        question: 'When are refunds paid?',
        shouldAbstain: false,
        tags: ['billing'],
      },
      { id: 'office-cat', question: 'Which colour is the office cat?' },
      { id: 'opening-hours', question: 'When do you open?', shouldAbstain: true },
    ])

    // `id` and `shouldAbstain` are typed; the other fields are `unknown`, for the caller to check.
    expectTypeOf(cases).toEqualTypeOf<readonly JsonCase[]>()
    expectTypeOf(cases[0]?.id).toEqualTypeOf<string | undefined>()
    expectTypeOf<JsonCase>().toExtend<EvalCase>()
    const first = cases[0]
    if (first === undefined) throw new Error('no case')
    expectTypeOf(first.question).toBeUnknown()
    const question = typeof first.question === 'string' ? first.question : ''
    expect(question).toBe('When are refunds paid?')

    // Each mistake names its line, counted from 1, so the dataset can be fixed by hand.
    const mistakes: readonly (readonly [string, string])[] = [
      ['{"id":"q1"}\n{"id": "q2",\n', 'line 2: not JSON'],
      ['{"id":"q1"}\n\n["q2"]\n', 'line 3: not a JSON object'],
      ['null', 'line 1: not a JSON object'],
      ['{"id":"q1"}\n{"id":2,"question":"two"}\n', 'line 2: no string id'],
      ['{"id":"q1","shouldAbstain":"yes"}', 'line 1: shouldAbstain is not a boolean'],
      ['{"id":"q1"}\n{"id":"q2"}\n\n{"id":"q1"}\n', 'line 4: id q1 already on line 1'],
    ]
    for (const [dataset, message] of mistakes) {
      expect(() => readCases(dataset)).toThrow(LugosConfigError)
      expect(() => readCases(dataset)).toThrow(message)
    }
  })

  it('given a file saved with Windows line ends and whitespace-only lines, when readCases reads it, then the cases come back without the blank lines', () => {
    expect(readCases('{"id":"q1"}\r\n   \r\n{"id":"q2"}')).toEqual([{ id: 'q1' }, { id: 'q2' }])
    expect(readCases('')).toEqual([])
  })
})

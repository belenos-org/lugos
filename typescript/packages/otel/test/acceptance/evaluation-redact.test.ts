// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-FU10 (ADR 0020, section 6): the trace's `redact` applied to a judge's explanation recorded on
// the evaluation event, at the place `'assistant'`, since the explanation is model output.
import { describe, expect, it } from 'vitest'
import { evaluationEvent, type RedactWhere } from '../../src/index.ts'

const scored = {
  name: 'judge',
  value: 1,
  label: 'correct',
  explanation: 'The answer repeats the customer address jane@example.com.',
  responseId: 'resp-1',
}

describe('FR-FU10', () => {
  it('FR-FU10: given an evaluation record with an explanation and a redact function, when evaluationEvent builds the event with content event, none or absent, then without redact, then with event the explanation is redact(explanation, assistant) and redact ran once with assistant, with none or absent redact never runs and no explanation is set, and without redact the event is identical to today', () => {
    const calls: [string, RedactWhere][] = []
    const redact = (text: string, where: RedactWhere): string => {
      calls.push([text, where])
      return text.replace('jane@example.com', '[email]')
    }

    const withContent = evaluationEvent(scored, { content: 'event', redact })
    expect(withContent).toStrictEqual({
      name: 'gen_ai.evaluation.result',
      attributes: {
        'gen_ai.evaluation.name': 'judge',
        'gen_ai.evaluation.score.value': 1,
        'gen_ai.evaluation.score.label': 'correct',
        'gen_ai.evaluation.explanation': 'The answer repeats the customer address [email].',
        'gen_ai.response.id': 'resp-1',
      },
    })
    expect(calls).toStrictEqual([[scored.explanation, 'assistant']])

    calls.length = 0
    const none = evaluationEvent(scored, { content: 'none', redact })
    const absent = evaluationEvent(scored, { redact })
    expect(calls).toStrictEqual([])
    expect(none.attributes).not.toHaveProperty(['gen_ai.evaluation.explanation'])
    expect(absent).toStrictEqual(none)

    expect(evaluationEvent(scored, { content: 'event' })).toStrictEqual({
      name: 'gen_ai.evaluation.result',
      attributes: {
        ...withContent.attributes,
        'gen_ai.evaluation.explanation': scored.explanation,
      },
    })
    expect(evaluationEvent(scored)).toStrictEqual(none)
    expect(evaluationEvent(scored, { content: 'none' })).toStrictEqual(none)
  })

  it('FR-FU10: given a redact function that returns no text, as an untyped caller may write, when evaluationEvent builds the event with content event, then the explanation is not recorded as it was given', () => {
    // A JavaScript caller's function, typed only by the check a caller's code may make.
    const forgetful: unknown = () => undefined
    const isRedact = (value: unknown): value is (text: string, where: RedactWhere) => string =>
      typeof value === 'function'
    if (!isRedact(forgetful)) throw new Error('not a function')
    const event = evaluationEvent(scored, { content: 'event', redact: forgetful })
    expect(JSON.stringify(event)).not.toContain('jane@example.com')
  })
})

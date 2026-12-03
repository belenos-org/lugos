// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-EVL12 (ADR 0014, section 6): the OpenTelemetry evaluation event built from feedback records,
// checked against the vendored fixture of `semantic-conventions-genai` v0.1.0.
import { describe, expect, it } from 'vitest'
import { evaluationEvent } from '../../src/index.ts'
import { EVALUATION_EVENT } from '../support/evaluation-event.ts'

const { attributes: names } = EVALUATION_EVENT

const scored = {
  runId: 'run-7',
  name: 'judge',
  at: 1_700_000_000_000,
  value: 1,
  label: 'correct',
  explanation: 'The answer repeats the customer address.',
  responseId: 'resp-1',
}
const failed = {
  runId: 'run-7',
  name: 'trajectoryMatch',
  at: 1_700_000_000_000,
  error: 'judge_failed',
  reason: 'the judge failed: model_failed for user jane@example.com',
}

describe('FR-EVL12', () => {
  it('FR-EVL12: given feedback records with an explanation, an error and a response id, when evaluationEvent runs with default options then with content event, then the event and attribute names come from the v0.1.0 fixture, no attribute holds the explanation or reason by default, error.type is one of the four codes or _OTHER, and gen_ai.agent.id is never set', () => {
    const event = evaluationEvent(scored)
    const error = evaluationEvent(failed)
    const withContent = evaluationEvent(scored, { content: 'event' })
    const unknown = evaluationEvent({ ...failed, error: 'boom' })

    expect(event).toStrictEqual({
      name: EVALUATION_EVENT.name,
      attributes: {
        [names.name.name]: 'judge',
        [names.scoreValue.name]: 1,
        [names.scoreLabel.name]: 'correct',
        [names.responseId.name]: 'resp-1',
      },
    })
    expect(error).toStrictEqual({
      name: EVALUATION_EVENT.name,
      attributes: { [names.name.name]: 'trajectoryMatch', [names.errorType.name]: 'judge_failed' },
    })
    expect(withContent.attributes[names.explanation.name]).toBe(scored.explanation)
    expect(evaluationEvent(failed, { content: 'event' }).attributes).toStrictEqual(error.attributes)
    expect(unknown.attributes[names.errorType.name]).toBe(EVALUATION_EVENT.otherError)
    for (const code of ['not_applicable', 'output_invalid', 'judge_failed', 'scorer_failed']) {
      expect(evaluationEvent({ ...failed, error: code }).attributes[names.errorType.name]).toBe(
        code,
      )
    }
    for (const each of [event, error, unknown]) {
      const values = JSON.stringify(Object.values(each.attributes))
      expect(values).not.toContain('address')
      expect(values).not.toContain('jane@example.com')
    }
    for (const each of [event, error, withContent, unknown]) {
      expect(Object.keys(each.attributes)).not.toContain('gen_ai.agent.id')
      expect(JSON.stringify(each)).not.toContain('run-7')
    }
  })
})

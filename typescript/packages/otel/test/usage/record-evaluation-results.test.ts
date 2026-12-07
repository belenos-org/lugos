// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: turn the score of a run into the OpenTelemetry evaluation event, so that the tools that
// read GenAI telemetry show it next to the run.
import { type Evaluation, type EvaluationEvent, evaluationEvent } from '@lugos/otel'
import { describe, expect, it } from 'vitest'

// A feedback record, as `feedbackFrom` of @lugos/evals returns it; any object of this shape works.
const record: Evaluation & { readonly runId: string; readonly reason?: string } = {
  runId: 'run-7',
  name: 'correctness',
  value: 1,
  label: 'correct',
  explanation: 'The answer gives the customer the 14-day delay of the policy.',
  responseId: 'resp-42',
}

describe('record evaluation results', () => {
  it('given a feedback record, when evaluationEvent builds the event, then it carries the name, score, label and response id, and the judge explanation only when content is asked for', () => {
    const event: EvaluationEvent = evaluationEvent(record)

    expect(event).toEqual({
      name: 'gen_ai.evaluation.result',
      attributes: {
        'gen_ai.evaluation.name': 'correctness',
        'gen_ai.evaluation.score.value': 1,
        'gen_ai.evaluation.score.label': 'correct',
        'gen_ai.response.id': 'resp-42',
      },
    })
    // The explanation can quote user content, so it is recorded only on request.
    const withContent = evaluationEvent(record, { content: 'event' })
    expect(withContent.attributes['gen_ai.evaluation.explanation']).toBe(record.explanation)
    // The application emits it through its own Logs API, under the scored span's context, e.g.
    // logger.emit({ eventName: event.name, attributes: event.attributes, context })
  })

  it('given a run that was not scored, when evaluationEvent builds the event, then error.type holds the not-scored code and the free-text reason is never recorded', () => {
    // A whole feedback record can be passed: the fields the event does not read are ignored.
    const notScored = {
      runId: 'run-8',
      name: 'correctness',
      error: 'judge_failed',
      reason: 'the judge failed: model_failed',
    }
    const failed = evaluationEvent(notScored)

    expect(failed.attributes).toEqual({
      'gen_ai.evaluation.name': 'correctness',
      'error.type': 'judge_failed',
    })
  })
})

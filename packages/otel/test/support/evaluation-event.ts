// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The vendored fixture of FR-EVL12 (ADR 0014, section 6): the event `gen_ai.evaluation.result`
// and its attributes, copied from `open-telemetry/semantic-conventions-genai` at the tag `v0.1.0`
// (2026-11-21), with the file and line of each row. The event and its `gen_ai.evaluation.*`
// attributes have the Development status; `error.type` is stable.

export const EVALUATION_EVENT = {
  name: 'gen_ai.evaluation.result',
  file: 'model/gen-ai/events.yaml',
  line: 75,
  attributes: {
    errorType: { name: 'error.type', line: 83, via: 'model/gen-ai/common.yaml:3-8' },
    name: { name: 'gen_ai.evaluation.name', line: 84, requirement: 'Required' },
    scoreValue: {
      name: 'gen_ai.evaluation.score.value',
      line: 86,
      requirement: 'Conditionally Required',
    },
    scoreLabel: {
      name: 'gen_ai.evaluation.score.label',
      line: 89,
      requirement: 'Conditionally Required',
    },
    explanation: { name: 'gen_ai.evaluation.explanation', line: 92, requirement: 'Recommended' },
    responseId: { name: 'gen_ai.response.id', line: 94, requirement: 'Recommended' },
  },
  /** The fallback value of `error.type` in the conventions' registry. */
  otherError: '_OTHER',
} as const

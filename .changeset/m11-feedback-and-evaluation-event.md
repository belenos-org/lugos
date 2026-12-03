---
"@lugos/evals": minor
"@lugos/otel": minor
---

Feedback records and the OpenTelemetry evaluation event (M11, ADR 0014, section 6).

- `@lugos/evals`: `feedbackFrom({ runId, scores, clock, link? })` gives one JSON-safe record per scorer of a run, and `formatFeedback` writes them as JSONL.
- `@lugos/otel`: `evaluationEvent(record, { content? })` builds the `gen_ai.evaluation.result` event of semantic-conventions-genai v0.1.0, for the application to emit through its own Logs API. The judge's explanation is recorded only with `content: 'event'`, and a record's free-text reason never.

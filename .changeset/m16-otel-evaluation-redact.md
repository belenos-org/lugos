---
"@lugos/otel": minor
---

`redact` on the evaluation event (M16, ADR 0020, section 6).

- `evaluationEvent(record, { content: 'event', redact })` records the judge's explanation as `redact(explanation, 'assistant')`: an explanation is model output, so the trace's `redact` function serves here unchanged, and `RedactWhere` gains no member.
- With `content: 'none'`, the default, `redact` is never called. Without `redact`, the event is the same as before.
- When `redact` is given, the explanation is never recorded as given, even if `redact` returns no text.

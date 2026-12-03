---
"@lugos/otel": minor
---

Redaction of recorded content (M13, ADR 0016, section 9).

- `TraceOptions` gains `redact?: Redact`, the caller's synchronous `(text, where) => string`. With `content: 'span'` it is applied to each string leaf of the four content attributes: the run's input (`'user'`), each tool call's arguments (`'tool.arguments'`, parsed then walked, or one text when not JSON), each tool result of kind `value` (`'tool.result'`) and the run's output (`'assistant'`). Object keys, numbers and booleans are kept. With `content: 'none'`, the default, it is never called; without it, nothing changes.
- `Redact` and `RedactWhere` type the function. `@lugos/context`'s `redaction` takes the same shape, so one function redacts model requests and spans alike.

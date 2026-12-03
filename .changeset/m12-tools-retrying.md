---
"@lugos/tools": minor
---

Add `retrying(tool, policy)` and `RetryPolicy` (M12, ADR 0015, section 9).

- `retrying` returns the tool itself unless it is declared `idempotent: true`. Otherwise its `execute` runs again with the same `ctx`, so the same `idempotencyKey` and `callId`, after a throw, `tool_failed` or `tool_timeout`, up to `maxRetries` times; never after `input_invalid`, `output_invalid` or `denied`, and a value or a `toolElicitation` is returned at once. It stops once `ctx.signal` is aborted and returns or throws the last outcome.
- `RetryPolicy { maxRetries, delayMs(attempt), sleep? }` has no default count or delay; `maxRetries` must be an integer of at least 0 (`LugosConfigError`). The default `sleep` is a timer, started only when a retry happens, that rejects with `signal.reason` on abort. Jitter is the caller's, inside `delayMs`.

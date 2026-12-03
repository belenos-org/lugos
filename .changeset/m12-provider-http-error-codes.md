---
"@lugos/provider-http": minor
---

Provider error codes (M12, ADR 0015, sections 5 and 6).

- `ProviderErrorCode` gains `context_overflow`, `rate_limited`, `quota_exceeded` and `overloaded`, chosen by one rule for the three wire formats, from the error's `code`, `type` and `details.error_code` read apart. `status` and `providerCode` stay raw beside the code.
- `ProviderErrorOptions` gains `retryable?`, which overrides the value derived from the code and the status. `retryable` now means "a later attempt may succeed": true for `rate_limited` and `overloaded`, false for `quota_exceeded`, `context_overflow` and `credentials_unavailable`, by status for `provider_error`.
- A response with the header `x-should-retry: false` is not retryable and is not retried, whatever its code.

**Behaviour change.** These failures read `provider_error` in 0.9.0 and now read their own code, in `ProviderError.code` and in `run.error.code`. The re-coding is shared by model calls and by `embed` and `transcribe`, whose rejected `ProviderError` gets the same codes:

- any 429 is `rate_limited`, retried as before, unless it signals a quota or spend limit (`insufficient_quota`, a code ending in `_spend_limit_exceeded`, or `details.error_code: "enforced_spend_limit_reached"`): then it is `quota_exceeded` and is **no longer retried**;
- a 529, and an `overloaded_error` or `server_is_overloaded` code (a 503 carrying it included, and an `error` event inside a stream), is `overloaded`;
- a `context_length_exceeded` code, or a 400 whose message begins `prompt is too long`, is `context_overflow`;
- a failed response carrying `x-should-retry: false` is `retryable: false` and is sent once.

A 401, a 503 without one of these codes, an Open Responses 400 and every other failure stay `provider_error`; a refusal stays the finish reason `content-filter`. No existing test asserted `provider_error` on a re-coded failure, so none was updated under FR-RES0. A caller that branched on `code === 'provider_error'` to retry or fall back should branch on `retryable`, or on the new codes.

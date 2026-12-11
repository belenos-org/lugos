---
"@lugos/provider-http": minor
---

Opt-in time limits for each attempt (ADR 0022, amended on 11 December 2026). `httpProvider` takes `timeoutMs`, the longest wait for the response headers of each attempt of any request, and `idleTimeoutMs`, the longest gap between two chunks of a model call's streamed reply. Either ends the attempt as a `ProviderError` `provider_error` of status 0, `retryable` (`Timed out: no response within <ms> ms`, `Timed out: no data for <ms> ms`); a silent attempt is retried like a network error. Both are measured with the provider's `sleep`. There is still no default limit: without them, a request waits until its signal aborts.

---
"@lugos/models": minor
---

Create the `@lugos/models` package (M12, ADR 0015, sections 1 and 7). It depends on `@lugos/core` only and joins the fixed version group.

- `fallbackModel(ports, { shouldFallBack?, onFallBack? })` returns a `ModelPort` that tries `ports` in order. It moves to the next port only before the first part, when the current one throws or yields an `error` part first and `shouldFallBack` accepts the failure; by default, only a failure whose `retryable` is `true`, read structurally. Never on abort, never on a finish; the last port's failure keeps its form; `id` is the first port's; an empty list throws `LugosConfigError`.
- `routedModel(choose, { id })` returns a `ModelPort` that streams from the port `choose(request)` returns for each model call. A throwing `choose` rejects the stream before any port is called.
- `FallbackOptions` types `fallbackModel`'s options.
- `cachedModel(port, cache, { key?, onError? })` returns a `ModelPort` that replays a reply from the caller's `ModelCache`. It stores only a stream ending in a `finish` `stop` or `tool-calls` whose provider data is JSON, with that `finish` as its last part, starts `set` when the stream ends without awaiting it, replays with the `finish` usage set to zero, checks the signal before each replayed part, and turns a failing `get` or `set`, or an invalid stored entry (`cache_entry_invalid`), into a miss reported to `onError`. The default key is the SHA-256 hex of `JSON.stringify([port.id, request without signal])`, through `crypto.subtle`.
- `rateLimited(port, limiter)` returns a `ModelPort` that awaits the caller's `RateLimiter.acquire(request, signal)` before calling the port, calls the `release` it may return exactly once (end of stream, early `break`, or the signal's `abort` event), and passes each `finish` usage to `record` before yielding it.
- `ModelCache`, `CachedModelOptions` and `RateLimiter` type them.

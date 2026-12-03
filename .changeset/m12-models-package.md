---
"@lugos/models": minor
---

Create the `@lugos/models` package (M12, ADR 0015, sections 1 and 7). It depends on `@lugos/core` only and joins the fixed version group.

- `fallbackModel(ports, { shouldFallBack?, onFallBack? })` returns a `ModelPort` that tries `ports` in order. It moves to the next port only before the first part, when the current one throws or yields an `error` part first and `shouldFallBack` accepts the failure; by default, only a failure whose `retryable` is `true`, read structurally. Never on abort, never on a finish; the last port's failure keeps its form; `id` is the first port's; an empty list throws `LugosConfigError`.
- `routedModel(choose, { id })` returns a `ModelPort` that streams from the port `choose(request)` returns for each model call. A throwing `choose` rejects the stream before any port is called.
- `FallbackOptions` types `fallbackModel`'s options.

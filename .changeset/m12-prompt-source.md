---
"@lugos/models": minor
---

Add the prompt source port and `cachedPromptSource` (M12, ADR 0015, sections 2 and 8).

- `PromptSource`, `PromptRef` and `Prompt` type the caller's store of prompts: `get(ref, { signal? })` resolves a name, with an immutable `version` or a movable `label` (never both), to a prompt with a concrete `version`, its `text` unmodified and the `label` it was resolved through. A missing name, version or label rejects with a `LugosError` coded `prompt_not_found`; an aborted signal with `signal.reason`.
- `cachedPromptSource(source, { maxAgeMs, clock, fallback?, onError? })` returns a `PromptSource` that caches a version forever, and a label or a bare name for `maxAgeMs` measured with the caller's `clock`, then serves it stale while one revalidation runs. Concurrent fetches of one reference share one source call, which receives no signal: each caller races its own, and an abandoned miss still warms the cache. Failures are never cached; a failed revalidation keeps the stale entry and reaches `onError`. `fallback(ref)` answers a failed miss, except a `prompt_not_found` or `config_invalid` rejection or an aborted caller, with its prompt unmodified and uncached, and `onError` receives the failure. A reference with both `version` and `label` rejects, and a `maxAgeMs` that is not a finite number ≥ 0 throws, with `LugosConfigError`. The cache holds one entry per distinct reference: never build a reference from user input.
- `CachedPromptSourceOptions` types its options.

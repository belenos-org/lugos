---
'@lugos/core': minor
'@lugos/provider-openai-compatible': minor
---

`@lugos/core` enforces budgets: each request carries the largest `maxOutputTokens` that fits the remaining tokens and money, a model call that cannot fit is not made, missing usage is charged at its worst case, and `usage` events carry `cost`. `@lugos/provider-openai-compatible` adds `embedding(modelId)` and `transcription(modelId)`. Breaking: `ProviderError` now extends `LugosError` with `code: 'provider_error'`; the provider's own code moved to `providerCode`.

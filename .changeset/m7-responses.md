---
'@lugos/provider-openai-compatible': minor
---

Add `responses(modelId)`, a stateless Open Responses 2026-04-24 model that shares the provider's credentials, retries and errors: each model call sends the whole history with `store: false`.

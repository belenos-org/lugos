---
'@lugos/provider-http': minor
---

A Messages API model (ADR 0012, section 3): `provider.messages(modelId, { maxTokens })` speaks version `2026-10-21` over `POST /messages`, with the provider's credentials, retries, errors and `body`. `maxTokens` is required. Thinking and redacted thinking blocks come out as provider data (`messages/<name>`) and go back unchanged, at their place, at the next model call. `temperature` and `seed` are not sent; `pause_turn` finishes `interrupted`; input usage counts the cache reads and writes. New type: `MessagesOptions`.

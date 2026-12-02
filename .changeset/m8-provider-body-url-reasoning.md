---
'@lugos/provider-http': minor
---

Bring your own endpoint (ADR 0012, sections 3b and 4). The base URL's query is kept after each path (`https://h/x?api-version=v` gives `https://h/x/chat/completions?api-version=v`), and a base URL with a fragment is refused. A `body` option, on the provider and per model (`chat(modelId, { body })`, `responses(modelId, { body })`), adds the caller's fields to every model call's body, resolved at every attempt; the fields a model sets are reserved and refused with `LugosConfigError`. The Open Responses model keeps reasoning items that carry `encrypted_content` as provider data and sends them back, without their id or raw content. The `credentials_unavailable` message now reads "apiKey, headers or body failed". New types: `ModelOptions`, `BodyOption`.

---
'@lugos/provider-http': minor
---

`responses(modelId, { reasoningText: true })` keeps a reasoning item's raw `reasoning_text` content as provider data and sends it back as the item's `content`, for servers that return reasoning as raw text and refuse `include`. Off by default: the Open Responses 2026-04-24 input schema allows no reasoning content, so a strict server may refuse it. Without the option the raw text is not kept. New type: `ResponsesOptions`.

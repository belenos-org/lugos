---
"@lugos/context": minor
---

Images and files in model requests (M20, ADR 0025).

- `compaction` gains `mediaTokens` (default `MEDIA_TOKENS` from `@lugos/core`): the trigger's `requestBytes` counts each image or file part as that many tokens instead of its base64 `data`, as the run's input bound does; a text-only request counts as before. `summarize` receives the head with its media parts.
- `redaction` and `redactMessages` redact the text parts of tool content (as `'tool.result'`) and pass image and file parts unchanged.

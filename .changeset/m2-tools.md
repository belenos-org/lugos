---
'@lugos/tools': minor
---

`@lugos/tools` exports `defineTool`: a core `Tool` from a Standard Schema with JSON Schema support, or `{ schema, validate }`. The model sees the schema's draft-2020-12 input form and `execute` receives the typed, validated input. An optional `output` schema turns an invalid result into an `output_invalid` error result, `timeoutMs` (with an injectable `timeoutSignal`) aborts the tool's signal and returns `tool_timeout`, and `maxResultBytes` replaces a larger result with `{ truncated: true, originalBytes, preview }` that fits the cap. A schema without a JSON Schema form or a `maxResultBytes` below 64 throws `LugosConfigError`.

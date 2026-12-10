---
"@lugos/tools": minor
---

Tool content (M20, ADR 0025). A tool built with `defineTool` may return `toolContent(parts, output)` from `@lugos/core`: the output schema and `maxResultBytes` apply to its `output` only, and its parts pass unchanged.

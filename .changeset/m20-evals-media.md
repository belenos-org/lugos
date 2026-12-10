---
"@lugos/evals": minor
---

Cases with images and files (M20, ADR 0025). `RunCase.input` is a `RunInput` from `@lugos/core`: `caseFromRun` keeps a text-only input as its text, and an input with image or file parts as its parts. Judges render each media part as `[image image/png]` or `[file application/pdf report.pdf]`, never its bytes or URL. Passages are still read from `value` results only, so tool content contributes none. The agent `scoredAgent` returns passes a run input of content parts through.

**Upgrading from 0.9:** code that reads `RunCase.input` as a string narrows it first.

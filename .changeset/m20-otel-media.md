---
"@lugos/otel": minor
---

Images and files in recorded content (M20, ADR 0025). `tracedAgent` takes a run input of content parts; with `content: 'span'`, each image or file part is recorded as `{ type: 'blob', modality, mime_type }` (modality `image` or `document`), never its bytes or its URL, and tool content as its `output` only. `redact` sees text only.

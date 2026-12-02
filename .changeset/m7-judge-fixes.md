---
'@lugos/provider-openai-compatible': patch
---

Open Responses: argument deltas are matched to their function call by `output_index`, so two calls with empty item ids no longer share arguments, and a done item without `arguments` keeps the arguments its deltas built.

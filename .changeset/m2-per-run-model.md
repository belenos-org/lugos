---
'@lugos/core': minor
---

Add `RunOptions.model`: a `ModelPort` that replaces the agent's model for one run, for example to call the provider with a user's own key. It must have the same `id` as the agent's model, or `run` throws `LugosConfigError`; a resumed run uses it only when it is given again.

---
'@lugos/elysia': patch
---

`lugos({ agents })` throws `LugosConfigError` naming the shared name when two agents have the same `defineAgent` name. A run resumes only on the route of the agent whose name its stored state records, so two agents sharing a name would accept each other's resumes.

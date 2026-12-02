---
'@lugos/core': minor
---

Provider data (ADR 0012): a `ProviderDataPart` `{ type: 'provider-data', source, data }` joins `ModelStreamPart` and `AssistantMessage`'s content. The core keeps these parts in arrival order, first in the assistant message, in the run's history and serialized state, so a resume sends them back; it never reads `data`, no event carries them (except the serialized state of `interrupt`), and a `data` that is not JSON ends the run with `run.error` code `provider_data_invalid`. Hooks see them in `afterModel`'s reply and in `ctx.messages`. A consumer's exhaustive `switch` on stream or message parts gains a case.

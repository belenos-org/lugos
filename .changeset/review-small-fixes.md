---
'@lugos/provider-openai-compatible': patch
'@lugos/elysia': minor
---

`@lugos/provider-openai-compatible` no longer merges streamed tool calls that carry no `index`: a fragment with a new `id` starts a new call, and a fragment with neither `index` nor `id` continues the last call. `@lugos/elysia` calls `approvals.canAnswer(actor, record, answer)` with the answer each resume entry gives, `{ answer: 'approved', input? }` or `{ answer: 'denied', reason? }`, so an application can let an actor approve without editing the tool input, or refuse denials. A `canAnswer` that ignores the new parameter keeps working unchanged.

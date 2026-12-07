---
"@lugos/elysia": minor
---

Resume refusals reported to the caller (M16, ADR 0020, section 5): `approvals.onRefusal(refusal)`, optional, is awaited before each resume the plugin refuses before the approval desk (a run of another agent 404, a refusal of the resume entries 400, 403, 404 or 409, a refusal by `canAnswer` 403), with `{ status, actor, runId?, requestIds }`. If it throws or rejects, the plugin answers 500 and the desk is not called. Refusals the desk writes, the `Response`s of `actor` and `start` and a throwing `canAnswer` are not reported. An `onRefusal` that is not a function throws `LugosConfigError` when the plugin is built. Without `onRefusal`, every response is unchanged.

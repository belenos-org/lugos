---
'@lugos/core': minor
---

Middleware decisions (`proceed`, `deny`, `guide`, `interrupt`) on `beforeModel`, `afterModel`, `beforeTool` and `afterTool`, and interrupt and resume: tools with `needsApproval` pause the run with a serializable state, and `run(undefined, { resume, approvals })` continues it in any process with the original `runId`. Breaking: a middleware `interrupt` decision carries a `reason`; the runtime assigns the request id.

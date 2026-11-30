---
'@lugos/hitl': minor
---

First `@lugos/hitl` API: `createApprovals({ store, clock })` returns an `ApprovalDesk` that records the requests of a run's `interrupt` events as `pending` with assignees, `createdAt` and `expiresAt` (the run's latest state stored once), reads them with `get`, answers them idempotently (`ok`, `conflict`, `expired` or `missing`, with `approved`, `edited` and `denied` statuses), lists an assignee's pending requests by creation time with `queue`, and returns `resumeOptions(runId)` once every request of the run's latest state is answered, claiming the run so it resumes once. Expiry needs no timer: an overdue request reads as `expired` and resumes as denied with the reason `expired`. A stored record of another run or tool call never answers a request: it resumes as denied. `memoryApprovalStore()` is the reference in-memory `ApprovalStore`, with `toJSON()` and `memoryApprovalStore.fromJSON(json)` to simulate a restart.

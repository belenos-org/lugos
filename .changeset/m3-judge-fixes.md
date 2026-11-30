---
'@lugos/hitl': minor
'@lugos/elysia': patch
---

`@lugos/hitl`: `desk.runAgent(runId)` reads the agent name recorded in a run's stored state, or `undefined` when the store holds none, without claiming the run. `@lugos/elysia` uses it with the lookups, so a resume posted to another agent's route gets 404 before any answer is written and the requests stay pending; the `resumeOptions` agent check stays as a second guard. A throwing `actor` hook or approval desk on `GET /approvals` now gives a generic 500 instead of a response carrying the thrown message.

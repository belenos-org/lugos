---
'@lugos/hitl': patch
'@lugos/elysia': patch
---

`@lugos/hitl`: `desk.resumeOptions(runId, { agent })` reads a run recorded by another agent as `missing`, before claiming it, so the run stays resumable by its own agent. `@lugos/elysia` passes the served agent's name, so a resume posted to another agent's route gets 404 instead of resuming the run with that agent's tools.

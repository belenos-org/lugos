---
'@lugos/core': minor
---

A tool can ask the user mid-call: `toolElicitation(elicitation, carry?)` (with `isToolElicitation` and the branded `ToolElicitation`) returned from `execute` interrupts the run with an elicitation request carrying the opaque `carry` (`ApprovalRequest.carry`). Resumed approved, the same tool call runs again with the same `callId` and `idempotencyKey`, `ctx.answer` and `ctx.carry`; denied, the model gets a denied result. Under `durable`, an approved elicitation request allows one attempt, like an approved unknown outcome. `run.started` now carries `model`, the id of the run's model. Stored run state may hold `carry` (server state): treat run stores as sensitive. **Breaking:** `defineAgent` now throws `LugosConfigError` naming the tool when two tools share a name (before, the later one silently won).

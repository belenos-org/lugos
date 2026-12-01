---
'@lugos/ag-ui': minor
---
Durable runs over AG-UI (ADR 0008, section 8). `AguiStart.durable` makes a new run durable: its record is created before `RUN_STARTED` is written. `AguiResume.durable` is the save port a resume runs with. The `resume` hook may return `{ unrecorded: events, runId }` (the new `AguiUnrecorded` type): the handler records those interrupt events through `interrupts` with the request context, exactly as after a run that interrupts, and streams the interrupt outcome; nothing runs. An unknown-outcome request maps to an interrupt with `reason: 'outcome_unknown'`, `toolCallId`, `metadata.lugos.effect` and `metadata.lugos.idempotencyKey`.

---
'@lugos/ag-ui': minor
---

`aguiHandler` honours all its options. `resume` serves a body with `resume` entries: a stored run resumes with the hook's answers, `context` and per-run `model`, detached from the client so that neither the request's signal nor a cancelled body stops it; a `pending` result streams the requests still waiting as an interrupt outcome, and nothing runs. `interrupts` records an interrupted run's requests before anything that depends on them is written, and a client abort never cancels it; without it, or when it fails, the run ends with `RUN_ERROR` `interrupt_not_recorded`. `activities` adds an `ACTIVITY_SNAPSHOT` after an event's own events, and after the recording for interrupts. `AguiPending` gains an optional `runId`, the lugos run id sent in `RUN_STARTED`'s `metadata.lugos.runId`; `AguiActivity` and the new `AguiPendingRequest` are exported from the domain types.

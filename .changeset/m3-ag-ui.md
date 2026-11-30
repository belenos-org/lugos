---
'@lugos/ag-ui': minor
---

First `@lugos/ag-ui` API. `aguiEvents` maps a run's events to AG-UI 1.0 events in a pure fold: the client's `threadId` and `runId` (the lugos run id only in `metadata.lugos.runId`), steps, text messages, tool calls and results exactly as the model receives them, `lugos.usage` and `lugos.discarded` custom events, outcomes `success`, `interrupt` and `cancelled` with `metadata.lugos.stopReason`, fixed `RUN_ERROR` messages, and usage only when no count is estimated. `aguiHandler(options)` serves a new run as Server-Sent Events to any Web-standard server, refuses invalid bodies with 400 before the run, and stops the run when the request aborts or the body is cancelled. Its options type (`agent`, `start`, `resume`, `interrupts`, `activities`) is final; `resume`, `interrupts` and `activities` take effect in the next M3 change.

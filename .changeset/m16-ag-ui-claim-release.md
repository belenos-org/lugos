---
"@lugos/ag-ui": minor
---

A resumed run's claim is given back when no work can have happened (M16, ADR 0020, section 4). `aguiHandler` now calls the resume's `release` once, after the run's terminal event, when the run emitted `run.error` right after `run.started`, with only `usage` events between them (an audit sink that refused the resume, a save that failed), and the resume is durable or approves no tool call. A `release` that rejects changes nothing the client sees. A non-durable resume that approved a tool call still keeps its claim, since the tool may have run before the first event: release it after checking, as before.

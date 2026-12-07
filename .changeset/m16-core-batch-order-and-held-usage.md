---
"@lugos/core": patch
---

Two event-order fixes (M16, ADR 0020, sections 2 and 3); the API is unchanged.

- A batch's approval requests raised while its tools run (`needsApproval`, a returned ask) are listed in the `interrupt` events, `approvals` and `pendingToolCalls` in tool-call order, with the request ids drawn for them in draw order, whatever the order in which the tool calls settle, including tool calls that settle together. Requests raised by `beforeTool` still come first. A batch with one request is unchanged.
- A durable run whose save fails (`run_store_failed`) now emits the `usage` events it held before `run.error`, so `RunResult.usage` counts every model call and tool call the execution charged. A save answered lost (`lease_lost`) is unchanged.

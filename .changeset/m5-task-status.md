---
'@lugos/hitl': minor
---
Add `runStatus(record, now)`, which reads a run's status (`running`, `stranded`, `interrupted`, `finished` with its stop reason and output, or `failed` with its error) from its run record, and `mcpTaskStatus` and `a2aTaskState`, which map it to the MCP Tasks extension's `TaskStatus` (2026-07-28) and to A2A 1.0.1's `TaskState`, with the types `RunStatus`, `FinishedStopReason`, `McpTaskStatus` and `A2aTaskState`.

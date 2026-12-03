---
"@lugos/core": minor
---

Usage reported by a tool (M13, ADR 0016, section 6).

- `ToolContext` gains `reportUsage?(usage: ReportedUsage)`, given to `execute` only. The reports of one tool call are summed and charged when it settles, whatever its outcome, with one `usage` event before its `tool.result` (or before the `interrupt` event of a returned ask). Invalid counts are dropped and the usage is marked `estimated`. A report made after the call settled is ignored; an aborted call's usage is lost.
- `ToolOutcome` gains an optional `usage`, so a durable run's journal entry carries the reported usage with the outcome, and a recovery that settles the journaled outcome charges it exactly once. Journals written before this change hold no usage and recover unchanged.

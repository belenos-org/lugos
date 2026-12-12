---
"@lugos/core": patch
---

What the model reads of a `write` or `external` tool call that runs again after a possible effect (`lugos-5is`; ADR 0008, last amendment of 12 December 2026). The API is unchanged.

- When an idempotent rerun or an approved retry throws, or returns a `toolError` whose code says that nothing happened (`tool_failed`, `denied`, `input_invalid`, `unknown_tool`, `tool_not_offered`), the model receives `tool_outcome_unknown` with the words of the error, and the journal keeps it so. A first attempt that fails still gives `tool_failed`, or the code of the tool.
- When a later deployment declared the tool `read`, the approved retry of a call that had begun saves its begin, so a second crash asks a human again instead of running the call under the same approval.
- When a later deployment made the tool the end tool, a tool content saved before is used, where the model received `tool_failed`.

---
"@lugos/core": patch
---

A deployment can remove or rename a tool between the process that began a call and the one that recovers the run (`lugos-k8d`; ADR 0008, section 5, amended on 12 December 2026). The journal is now read before such a call is refused. The API is unchanged.

- A `write` or `external` tool call whose outcome was saved keeps that outcome, where the model received `unknown_tool` or `input_invalid`.
- When the call had begun and may have run, the model receives `tool_outcome_unknown`, with no question to a human.
- When an approved call that may have run meets a missing tool, or a validation that throws, the model receives `tool_outcome_unknown` instead of `tool_failed`.

A call that had not begun is unchanged.

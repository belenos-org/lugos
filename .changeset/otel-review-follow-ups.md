---
"@lugos/otel": minor
---

A failed model call's `chat` span now ends with status ERROR and a bounded `error.type`, as the metric fold already counted it. A tool call whose name is none of the agent's tools (`unknown_tool`, `tool_not_offered`) gets the span name `execute_tool` and `gen_ai.tool.name` `_OTHER` on spans and metrics, so their series stay bounded; the name the model gave is recorded, as `lugos.tool.requested_name`, only with content `span`. A clock that steps back gives a duration of 0. An exception thrown by the caller's tracer or meter no longer fails the run, and a `redact` that throws leaves its attribute out.

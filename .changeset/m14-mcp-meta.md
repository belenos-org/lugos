---
"@lugos/mcp": minor
---

`connectMcp` gains `meta?: (ctx: ToolContext) => Record<string, string>` (M14, ADR 0017, section 9): its keys are set in `params._meta` of each `tools/call`, every round included, read with the tool call's context, for example the run's trace context (`traceparent`, unprefixed). A key the protocol reserves (`progressToken`, or one whose prefix has `modelcontextprotocol` or `mcp` as its second label, such as `io.modelcontextprotocol/` or `dev.mcp/`) ends the tool call `tool_failed` with a message naming it, and nothing is sent. Without `meta`, requests are unchanged.

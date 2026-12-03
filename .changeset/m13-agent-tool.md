---
"@lugos/tools": minor
---

Subagents as tools (M13, ADR 0016, section 11).

- `agentTool(options)` returns a tool, input `{ task }`, that runs a child agent inside the tool call. The child's output is the tool's value; a child that stops otherwise or fails gives `tool_failed` naming the reason or the error code. The usage of each child segment is reported to the parent with `ctx.reportUsage`, its `estimated` mark included, also when `onEvent` throws: that aborts the child and fails the call.
- A child that is interrupted becomes a returned ask whose `carry` holds its state: one boolean field per approval request, or the child's own elicitation. An approved resume resumes the child with the answers; a declined one does not resume it.
- `AgentToolOptions` types the options: `name`, `description`, a required `effect`, `child(ids)`, and the optional `context`, `output` and `onEvent`. The `ids` given to `child` derive from the parent call's idempotency key.

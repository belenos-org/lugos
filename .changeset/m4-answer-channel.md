---
'@lugos/core': minor
'@lugos/tools': patch
---
Add the answer channel: `AgentConfig.toolChoice` and `endOn` (the end tool's returned value, let through by `afterTool`, ends the run as `output`), tool-only answer mode (no `text.delta`; a reply without tool calls ends with `run.error` code `tool_call_missing`), `streamText` validation, `SerializedRunState.endOutput`, and export `isToolError`. `@lugos/tools` uses `isToolError` to pass coded tool errors through.

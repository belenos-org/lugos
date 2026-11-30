---
'@lugos/core': minor
---
Add elicitation: a tool with `elicitation(input)` interrupts with an `ApprovalRequest.elicitation` (`Elicitation { message, requestedSchema }`); a resume approved with `content` runs it once with `ToolContext.answer`, and a denial may carry MCP's `action`. `ApprovalRecord` and `ApprovalUpdate` gain `elicitation`, `content` and `action`. Misfit answers and a `conversation.last` that is not a positive integer throw `LugosConfigError`.

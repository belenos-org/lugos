---
"@lugos/context": minor
---

Create the `@lugos/context` package (M13, ADR 0016, sections 1, 8 and 9). It depends on `@lugos/core` only and joins the fixed version group. Each helper is a middleware over the core's `prepareModel` hook: it rewrites the request a model call sends, never the run's transcript.

- `toolSelection({ select, always?, endOn? })` offers at each step the tools `select(ctx, tools)` names, the `always` names and the end tool `endOn`, in the agent's order; names not in the request are ignored. A hidden tool that the model calls is refused with `tool_not_offered`. `ToolSelectionOptions` types its options.
- `redaction(redact)` applies the caller's synchronous `redact(text, where)` to each user text (`'user'`), assistant text (`'assistant'`), tool call input (`'tool.arguments'`, parsed and walked, so that it stays valid JSON) and tool result (`'tool.result'`) of the request, string leaf by string leaf; system messages, provider data, object keys and tool specs are never touched. `redactMessages(messages, redact)` is the same walk as a pure function. `Redact` and `RedactWhere` type the function.

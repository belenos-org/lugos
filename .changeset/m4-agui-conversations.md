---
'@lugos/ag-ui': minor
---
Add conversations to `aguiHandler` (`conversations` store, `AguiStart.conversationId`; a resume never takes an id), `AguiResume.release` (called only when `agent.run` throws on a resume, before the 500), the request context as the `interrupts` hook's second argument, and the elicitation interrupt (`reason: 'elicitation'`, a `responseSchema` describing MCP's `ElicitResult`, the bare form in `metadata.lugos.requestedSchema`).

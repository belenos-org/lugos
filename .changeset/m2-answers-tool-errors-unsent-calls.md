---
'@lugos/core': minor
---

**Breaking.** `Approvals` now maps each request id to an `ApprovalAnswer`: `{ answer: 'approved', input? }` or `{ answer: 'denied', reason? }`, instead of the strings `'approved'` and `'denied'`. An approved answer with `input` runs the tool with that edited input, validated again (an invalid edit gives an `input_invalid` error result), and a value result goes back to the model as `{ editedInput, output }`; a denied answer's `reason` reaches the model.

**Breaking.** The output of an error or denied tool result is now a tool error `{ code, message }`, with code `input_invalid`, `unknown_tool`, `tool_failed` or `denied` from the core. A tool returns `toolError(code, message)`, newly exported with `ToolError` and `ToolErrorCode`, to produce a coded error result without throwing.

A model call whose request was never sent, as an adapter says with `requestSent: false` on its `error` part or on the error it rejects with, is not charged and emits no `usage` event.

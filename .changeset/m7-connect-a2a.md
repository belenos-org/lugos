---
'@lugos/a2a': minor
---

Add `connectA2a`: a remote A2A 1.0 agent over JSON-RPC as one lugos tool, through the caller's `fetch` only. The card is read once at connection; the first JSON-RPC 1.0 interface is selected and must be on the card's origin unless listed in `origins`; no redirect is followed; `A2A-Version` and `Content-Type` are refused in `headers`. A tool call is one blocking `SendMessage` with `messageId` `<idempotencyKey>:<round>`; a completed task or a direct message is a value `{ text, data?, files?, taskId?, contextId? }` (raw bytes by size only), other states and errors are `tool_failed` values, and a task in `INPUT_REQUIRED` is a returned ask whose resume continues the same task. New types: `A2aOptions`, `A2aConnection`, `A2aCardInfo`.

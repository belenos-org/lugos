---
'@lugos/mcp': minor
---

A server's form questions during a tool call become interrupts. The resume retries `tools/call` with `inputResponses` and the exact `requestState`; `maxRounds` is enforced; URL-mode elicitations, sampling, roots and invalid forms end the call `tool_failed`; an answer that fails the form ends it `input_invalid`.

---
'@lugos/core': minor
---
`streamText: 'held'` holds a reply's text until `afterModel` proceeds, then emits it as one `text.delta` with the reply's `messageId`, after the model call's `usage` and before its first `tool.call`; a guided, denied, incomplete or aborted reply emits no text. A resumed batch now keeps reply order for its end tool calls when a later call was guided.

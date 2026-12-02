---
'@lugos/mcp': minor
---

Add `connectMcp(options)`, which connects to an MCP 2026-07-28 server through the caller's `fetch`, with the official client SDK pinned and no fallback to older versions. It lists every tool once, as core `Tool`s named `prefix + name`, with the server's description and `inputSchema` verbatim. A name outside `^[a-zA-Z0-9_-]{1,64}$`, a name listed twice, or an `effects` key that names no tool rejects with `LugosConfigError`. Annotations set the effect and `idempotent` only when the caller sets `trust`; otherwise tools are `external` and not idempotent. A failed tool call (`isError`, protocol or transport error) comes back as a `tool_failed` value. A server that cannot be reached or does not speak 2026-07-28 rejects with `LugosError` code `mcp_unavailable`. New types: `McpOptions`, `McpConnection`, `McpToolInfo`.

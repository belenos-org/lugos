---
'@lugos/core': minor
'@lugos/mcp': patch
---

A JSON object is now a plain object: a returned ask whose form or `carry` holds a `Date`, a `BigInt` or a class instance ends the tool call `tool_failed` instead of storing a value that JSON would change. `@lugos/core` exports `randomIds`, the default `IdGen`. `@lugos/mcp` gives each connection's request ids a prefix from a new option `ids` (default `randomIds`), so a retry after a restart never repeats the first request's JSON-RPC id, as MCP 2026-07-28 requires.

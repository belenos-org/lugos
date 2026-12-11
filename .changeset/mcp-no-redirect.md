---
"@lugos/mcp": minor
---

The MCP client follows no HTTP redirect (`lugos-9tm.1`). Every request goes to your `fetch` with `redirect: 'manual'`, and a 3xx answer, on the server's origin or elsewhere (or a browser's opaque redirect), is refused with `the MCP server answered HTTP <status>, a redirect lugos does not follow`: `connectMcp` rejects with `LugosError` `mcp_unavailable` at connection, and the model receives `tool_failed` during a tool call. Nothing is sent again, so a redirect can no longer carry a request and your `headers` to another URL; the Python and Rust clients, `@lugos/a2a` and `@lugos/provider-http` already followed none.

**Behaviour change.** Before, the official SDK sent a same-origin 307 or 308 again itself, with your `headers`, `authorization` included. Give `url` the server's final endpoint.

# @lugos/mcp

> **Status: pre-alpha, not published.** Milestone M6 is in progress: this package exports nothing yet.

## Purpose

Uses the tools of an MCP 2026-07-28 server from a lugos agent, through the official MCP TypeScript client SDK: the server's tools become lugos tools, their annotations map to effects only when the caller trusts the server, and a server's question during a tool call becomes a lugos interrupt answered by a resume ([ADR 0010](../../docs/decisions/0010-mcp-client-and-otel.md)).

## Install

Not published yet. Once it is published:

```sh
bun add @lugos/mcp
```

## API surface

None yet. The API arrives with milestone M6.

## Non-goals

- No default server, no default `fetch`, no environment read: the caller passes the URL and the `fetch`.
- No stdio transport, no OAuth, no URL-mode elicitation, no sampling or roots requests, no resources or prompts.
- No telemetry.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.

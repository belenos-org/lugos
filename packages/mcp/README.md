# @lugos/mcp

> **Status: pre-alpha, not published.** Milestone M6 (in progress): `connectMcp` lists an MCP 2026-07-28 server's tools as lugos tools, with annotations mapped to effects. Answering a server's questions during a tool call (input-required rounds, as interrupts) comes next in M6.

## Purpose

Uses the tools of an MCP 2026-07-28 server from a lugos agent, through the official MCP TypeScript client SDK (`@modelcontextprotocol/client`, pinned): the server's tools become plain lugos `Tool`s, and their annotations relax a safeguard only when the caller trusts the server ([ADR 0010](../../docs/decisions/0010-mcp-client-and-otel.md)).

- **Explicit connection.** The caller passes the server's URL and the `fetch` that reaches it: there is no default server, no default `fetch` and no environment read, so nothing reaches the network but the caller's URL through the caller's `fetch`. Credentials go in a `headers` callback, read at each request.
- **Listed once.** `connectMcp` discovers the server, lists every page of its tools once and returns them; a run never lists tools. The protocol version is pinned to 2026-07-28, without fallback: a server that cannot be reached or does not speak it makes `connectMcp` reject with `LugosError` code `mcp_unavailable`.
- **Names are never rewritten.** A tool's name is `prefix + MCP name`; a name outside `^[a-zA-Z0-9_-]{1,64}$` (MCP allows `.` and `/`) or listed twice rejects with `LugosConfigError` naming the tool. Drop it with `include`.
- **Effects.** An untrusted server's tools are `external` and not idempotent, MCP's own defaults; see the table below.

## Install

Not published yet. Once it is published:

```sh
bun add @lugos/mcp
```

## Minimal example

The server here is in process, built with the official server SDK (`@modelcontextprotocol/server`): its `fetch(Request)` answers over the real HTTP wire, with no socket. An application passes its platform's `fetch` and the server's real URL instead.

```ts runnable
import { defineAgent } from '@lugos/core'
import { connectMcp } from '@lugos/mcp'
import { fakeModel } from '@lugos/testing'
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'

const catalogue = createMcpHandler(() => {
  const server = new McpServer({ name: 'catalogue', version: '1.0.0' })
  server.registerTool(
    'count',
    { description: 'Counts the books.', annotations: { readOnlyHint: true } },
    () => ({ content: [{ type: 'text', text: '42 books' }] }),
  )
  return server
})

const connection = await connectMcp({
  url: 'http://catalogue.test/mcp',
  fetch: (input, init) => catalogue.fetch(new Request(input, init)),
  headers: () => ({ authorization: 'Bearer example-token' }), // read at each request
  prefix: 'catalogue_', // one prefix per server keeps names apart
  trust: true, // this server is ours: its readOnlyHint makes `count` a read tool
})
console.log(connection.tools.map(({ name, effect }) => `${name}: ${effect}`)) // ['catalogue_count: read']

const agent = defineAgent({
  name: 'librarian',
  model: fakeModel([
    [
      { type: 'tool-call', callId: 'c1', name: 'catalogue_count', input: '{}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ],
    [
      { type: 'text-delta', delta: 'There are 42 books.' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ],
  ]),
  tools: connection.tools,
  budget: { maxSteps: 2 },
})
const result = await agent.run('How many books?').result
console.log(result.stopReason, result.output) // end There are 42 books.
await connection.close()
```

## API surface

| Export | What it does |
|---|---|
| `connectMcp(options)` | Connects to an MCP 2026-07-28 server, lists its tools once and resolves with `{ tools, close }`. Rejects with `LugosError` code `mcp_unavailable` when the server cannot be reached or does not speak 2026-07-28, and with `LugosConfigError` for invalid options or tool names |
| `McpOptions` | The options below |
| `McpConnection` | `{ tools: readonly Tool[], close(): Promise<void> }`: the core `Tool`s, ready for `defineAgent` |
| `McpToolInfo` | What the server declares about one tool: `name` (without the prefix), `title?`, `description?` and `annotations` (`title`, `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`; empty when it declares none) |

`McpOptions`:

| Option | Default | Meaning |
|---|---|---|
| `url` | required | The server's endpoint, a string or a `URL` |
| `fetch` | required | The caller's `fetch`, the only way out to the network |
| `headers` | none | `() => Record<string, string>`, read at each request and set on it (credentials) |
| `prefix` | `''` | Prepended to every tool name |
| `include` | every tool | `(tool: McpToolInfo) => boolean`; a dropped tool is not checked, so one unusable tool does not make the server unusable |
| `trust` | `false` | `true`, or `(tool: McpToolInfo) => boolean`: whether the server's annotations may relax a safeguard |
| `effects` | none | A tool's effect by its MCP name, whatever the trust; a key that names no listed tool rejects with `LugosConfigError` |
| `needsApproval` | none | `(tool: McpToolInfo) => Tool['needsApproval']`: lugos sets no approval policy, the caller does |
| `maxRounds` | `10` | How many times one tool call may ask for input (rounds come next in M6); a positive integer |

Each tool has the server's `description` and its `inputSchema` verbatim (never dereferenced: a `$ref` stays a `$ref`), no `validate` (the server validates, and its error comes back as a value), and an `execute` that sends `tools/call` with the run's signal. It gives the model the result's `structuredContent` when present, else its `content` array. A result with `isError: true`, a protocol error or a transport error gives a `tool_failed` error with the server's text, as a value; arguments that are not a JSON object give `input_invalid` and send nothing. An aborted run aborts the request, and the run ends `aborted`.

### Effects

| What the server declares | Trusted | Untrusted or absent |
|---|---|---|
| `readOnlyHint: true` | `effect: 'read'` | `external` |
| otherwise, `openWorldHint: false` | `effect: 'write'` | `external` |
| otherwise | `effect: 'external'` | `external` |
| `idempotent` | `true` when `readOnlyHint !== true` and `idempotentHint === true` | absent (not idempotent) |

MCP says clients must consider annotations untrusted unless they come from trusted servers, so `trust` defaults to `false`: an untrusted server's tools are `external`, the strictest lugos effect, which the examples gate behind approval. `effects` pins a tool you know without trusting the server's other claims. `destructiveHint` and the other annotations reach you through `McpToolInfo`, for `needsApproval`. MCP has no field for lugos's idempotency key, so it is not sent: a trusted server that declares `idempotentHint` deduplicates by its arguments.

## What to know before using it

- **Everything from an untrusted server is untrusted content.** Tool results reach the model in `tool` parts. Tool definitions (`description`, `inputSchema`) reach it as tool definitions, which are neither `user` nor `tool` parts: instructions planted there are not contained by that rule. lugos adds no filter; `include` and wrapping the returned tools are yours.
- **`structuredContent` is not validated** against the tool's `outputSchema`: the result is untrusted content either way. Validation can return when the SDK validates only complete results.
- **One prefix per server.** `defineAgent` refuses two tools with one name, so a server listing `publish` beside your own `publish` fails at definition instead of taking the model's calls.
- **Tools are listed once.** `tools/list_changed` is not followed. A resume or a recovery in another process connects again; a tool the server no longer lists ends its call with an error value, as any missing tool.
- **The SDK writes to the console** on its own in a few cases (`console.warn` when it excludes a tool whose `x-mcp-header` declarations are invalid, `console.debug` when a server lacks a capability). It sends nothing anywhere, and the console cannot be injected.
- **Coming next in M6:** a server's elicitation during a tool call becomes a lugos interrupt, and the resume retries the call with the answer (a denied elicitation is not sent to the server); stores of run state then hold the server's `requestState` and are sensitive.

## Non-goals

- No default server, no default `fetch`, no environment read.
- No stdio transport and no OAuth: credentials go through `headers` or your `fetch`.
- No URL-mode elicitation, sampling or roots requests, resources or prompts, no `tools/list_changed`.
- No telemetry.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.

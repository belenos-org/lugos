# @lugos/mcp

> **Status: pre-alpha. Version 0.9.0 is on npm; this repository's code is ahead of it.** Milestone M6: `connectMcp` lists an MCP 2026-07-28 server's tools as lugos tools, with annotations mapped to effects, and a server's questions during a tool call become interrupts that a resume answers. Milestone M14: `meta` sets keys in each `tools/call` request's `_meta`, such as the run's trace context.

**Guide:** [Using tools from an MCP server](https://github.com/belenos-org/lugos/blob/main/docs/guides/mcp.md), a task-oriented walk-through with a complete program.

**Usage tests:** [`test/usage/`](https://github.com/belenos-org/lugos/tree/main/typescript/packages/mcp/test/usage), one complete, runnable program per task (connect, decide effects, answer a server's question, recover after a crash…).

## Purpose

Uses the tools of an MCP 2026-07-28 server from a lugos agent, through the official MCP TypeScript client SDK (`@modelcontextprotocol/client`, pinned): the server's tools become plain lugos `Tool`s, and their annotations relax a safeguard only when the caller trusts the server ([ADR 0010](../../../docs/decisions/0010-mcp-client-and-otel.md)).

- **Explicit connection.** The caller passes the server's URL and the `fetch` that reaches it: there is no default server, no default `fetch` and no environment read, so nothing reaches the network but the caller's URL through the caller's `fetch`. Credentials go in a `headers` callback, read at each request.
- **No redirect is followed.** Every request goes to `fetch` with `redirect: 'manual'`, and a 3xx answer, on the server's origin or elsewhere (or a browser's opaque redirect), is refused, never sent again: at connection `connectMcp` rejects with `mcp_unavailable`, during a tool call the model receives `tool_failed`, both with the message `the MCP server answered HTTP <status>, a redirect lugos does not follow`. The official SDK would send a same-origin 307 or 308 again with your `headers`; lugos does not, as `@lugos/a2a` and `@lugos/provider-http` follow none. A `fetch` of yours that follows redirects itself is outside this rule.
- **Listed once.** `connectMcp` discovers the server, lists every page of its tools once and returns them; a run never lists tools. The protocol version is pinned to 2026-07-28, without fallback: a server that cannot be reached or does not speak it makes `connectMcp` reject with `LugosError` code `mcp_unavailable`.
- **Names are never rewritten.** A tool's name is `prefix + MCP name`; a name outside `^[a-zA-Z0-9_-]{1,64}$` (MCP allows `.` and `/`) or listed twice rejects with `LugosConfigError` naming the tool. Drop it with `include`.
- **Effects.** An untrusted server's tools are `external` and not idempotent, MCP's own defaults; see the table below.
- **Server questions are interrupts.** When a server answers a tool call with `input_required` and a form, the run interrupts; the resume calls the tool again, and the tool retries the request with the answer. Nothing is kept in memory across the interrupt, so the resume can happen in another process.

## Install

Version 0.9.0 is on npm:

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
| `connectMcp(options)` | Connects to an MCP 2026-07-28 server, lists its tools once and resolves with `{ tools, close }`. Rejects with `LugosError` code `mcp_unavailable` when the server cannot be reached, answers with a redirect or does not speak 2026-07-28, and with `LugosConfigError` for invalid options or tool names |
| `McpOptions` | The options below |
| `Fetch` | The type of the `fetch` option: `(input, init?) => Promise<Response>` |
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
| `maxRounds` | `10` | How many `input_required` results one tool call accepts from the server, immediate retries included; a positive integer |
| `ids` | random UUIDs (`randomIds`) | An `IdGen` (`@lugos/core`): each connection prefixes its JSON-RPC request ids with `lugos-<id>:`, so ids never repeat across connections |
| `meta` | none | `(ctx: ToolContext) => Record<string, string>`, read with each tool call's context at each `tools/call`, every round included: its keys go in `params._meta`, for example the run's trace context from a `@lugos/otel` trace carrier held in the run context. A key the protocol reserves (`progressToken`, or one whose prefix has `modelcontextprotocol` or `mcp` as its second label, such as `io.modelcontextprotocol/`, `dev.mcp/` or `com.mcp.tools/`) ends the tool call `tool_failed` with a message naming it, and nothing is sent. Without it, lugos adds no `_meta` key |

Each tool has the server's `description` and its `inputSchema` verbatim (never dereferenced: a `$ref` stays a `$ref`), no `validate` (the server validates, and its error comes back as a value), and an `execute` that sends `tools/call` with the run's signal. It gives the model the result's `structuredContent` when present, else its `content` array. A result with `isError: true`, a protocol error, a transport error or a redirect gives a `tool_failed` error with the server's text, as a value; arguments that are not a JSON object give `input_invalid` and send nothing. An aborted run aborts the request, and the run ends `aborted`.

### Server questions (input-required rounds)

MCP 2026-07-28 lets a server answer `tools/call` with an `input_required` result: questions (`inputRequests`) and an opaque `requestState`, which the client sends back when it retries the request. lugos turns each form question into an interrupt ([ADR 0010](../../../docs/decisions/0010-mcp-client-and-otel.md), section 4):

- **One interrupt per question.** A form-mode `elicitation/create` request, checked with `@lugos/hitl`'s form rule (`parseElicitation`: MCP's primitive and enum schemas only), interrupts the run with an elicitation request `{ message, requestedSchema }`. Several questions in one result interrupt one after another, in key order; the server is retried once every one is answered.
- **The retry.** Resumed approved with `content`, the call runs again: the answer is checked against the form again (`checkElicitation`; content that fails it, for example written to the state without the desk, ends the call with `input_invalid` and sends nothing), then `tools/call` goes out with the same arguments, `inputResponses` `{ <key>: { action: 'accept', content } }` and exactly the `requestState` the server sent, never one it did not send. The retry has a JSON-RPC id of its own, even after a restart: each connection tags its request ids with a prefix from `ids` (random UUIDs by default), because the SDK numbers every new client's requests from 0 and MCP requires the retry's id to differ from the first request's; the tool definition is the same, so its `Mcp-Param-*` headers are mirrored again.
- **Rounds.** The server may answer the retry with new questions, a new round. A result with a `requestState` and no questions is retried at once, without interrupt. Each `input_required` result counts as one round; past `maxRounds`, the call ends with `tool_failed`.
- **What lugos does not answer.** A URL-mode elicitation, a `sampling/createMessage` or `roots/list` request, or a form outside MCP's rules ends the call with `tool_failed` and no interrupt. The client declares only the form `elicitation` capability, so a conforming server never sends the others. A result without `resultType` also ends the call with `tool_failed`: MCP 2026-07-28 requires it of servers on that version (earlier versions read its absence as complete), and the SDK refuses such a result.
- **A denied question is not sent to the server.** Denied (or declined, or cancelled), the call ends `denied` and the model receives the denial; the server is not called again, which MCP allows.
- **Which server asks.** The question's `message` is the server's own text. The only mark of the asking server is the tool call in the request (`call.name`, with its prefix): show it next to the question, as MCP asks clients to make the asking server clear.
- **`requestState` is sensitive.** It travels in the request's `carry`, which lugos never sends to a client (the AG-UI and Elysia adapters do not map it), but it is stored at rest in the serialized run state that your approval store's `saveRun` or your run store holds. A server may use it as a short-lived credential: protect those stores as you would a session store, and never send a raw `AgentEvent` stream (whose `interrupt` events hold the whole state) to a client.
- **An expired `requestState`.** A long pause before the answer may find the server's state expired: the server answers the retry with an error, which ends the call with `tool_failed`, as a value.
- **After a crash.** A process that dies while the retry is in flight leaves its outcome unknown: a durable run then interrupts with an unknown-outcome request for the call's key (`@lugos/hitl`), as for any `external` tool. Approved, the call starts over with a fresh `tools/call`, without the answer, so the server asks again from its first round.

```ts runnable
import { defineAgent, type SerializedRunState, type Tool } from '@lugos/core'
import { connectMcp } from '@lugos/mcp'
import { fakeModel } from '@lugos/testing'
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'

const deployer = createMcpHandler(() => {
  const server = new McpServer({ name: 'deployer', version: '1.0.0' })
  server.registerTool('deploy', { description: 'Deploys the release.' }, (ctx) =>
    ctx.mcpReq.inputResponses?.confirm === undefined
      ? {
          resultType: 'input_required',
          inputRequests: {
            confirm: {
              method: 'elicitation/create',
              params: {
                message: 'Deploy to production?',
                requestedSchema: {
                  type: 'object',
                  properties: { ok: { type: 'boolean' } },
                  required: ['ok'],
                },
              },
            },
          },
          requestState: 'signed-by-the-server',
        }
      : { content: [{ type: 'text', text: 'Deployed.' }] },
  )
  return server
})
const connect = () =>
  connectMcp({
    url: 'http://deployer.test/mcp',
    fetch: (input, init) => deployer.fetch(new Request(input, init)),
  })
const release = (tools: readonly Tool[], reply: 'call' | 'text') =>
  defineAgent({
    name: 'release',
    model: fakeModel([
      reply === 'call'
        ? [
            { type: 'tool-call', callId: 'c1', name: 'deploy', input: '{}' },
            { type: 'finish', finishReason: { unified: 'tool-calls' } },
          ]
        : [
            { type: 'text-delta', delta: 'Released.' },
            { type: 'finish', finishReason: { unified: 'stop' } },
          ],
    ]),
    tools,
    budget: { maxSteps: 2 },
  })

// The server asks; the run interrupts, and its state is stored (it holds the requestState).
const first = await connect()
const asked = await release(first.tools, 'call').run('Ship it.').result
await first.close()
const saved = JSON.stringify(asked.state)

// Later, maybe in another process: a new connection, and the resume with the answer.
const state: SerializedRunState = JSON.parse(saved)
const [question] = state.approvals
console.log(question?.call?.name, question?.elicitation?.message) // deploy Deploy to production?
const second = await connect()
const result = await release(second.tools, 'text').run(undefined, {
  resume: state,
  approvals: { [question?.requestId ?? '']: { answer: 'approved', content: { ok: true } } },
}).result
console.log(result.stopReason, result.output) // end Released.
await second.close()
```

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
- **The SDK adds two globals.** Importing `@lugos/mcp` has no side effect: the SDK is loaded by the first `connectMcp`, and its zod then adds `__zod_globalConfig` and `__zod_globalRegistry` to `globalThis`.
- **Trace context goes in `_meta`.** `headers` covers the HTTP exchange only; the context of a tool call travels in `params._meta` through `meta`, unprefixed (`traceparent`, `tracestate`, `baggage`), as the protocol allows. The client SDK adds its own `io.modelcontextprotocol/` keys there too. Whatever your propagator writes, `baggage` included, leaves the process.
- **Waits are bounded by the SDK and the run.** The client SDK fails a request that gets no answer within its default request timeout, 60 s (`DEFAULT_REQUEST_TIMEOUT_MSEC`), at connection (`mcp_unavailable`) and in a tool call (`tool_failed`); lugos sets no other limit. A tool call also ends with its run's signal, so a deadline on the run bounds it: `agent.run(input, { signal: AbortSignal.timeout(120_000) })` ends the run `aborted` at 2 minutes, whatever the server does.
- **Response size is yours to cap.** lugos and the SDK read each response whole, and a tool result goes to the next model call as the server sent it: lugos sets no size limit. Cap it in the `fetch` you pass, with a body that fails past your limit, as in [Capping responses](#capping-responses); the tool call then ends `tool_failed` and the model receives the short error instead (the Python and Rust ports test this recipe).
- **The SDK writes to the console** on its own in a few cases (`console.warn` when it excludes a tool whose `x-mcp-header` declarations are invalid, `console.debug` when a server lacks a capability). It sends nothing anywhere, and the console cannot be injected.

### Capping responses

A `fetch` whose response bodies fail once they pass a limit, to pass to `connectMcp` (or `connectA2a`). The limit holds for each response, so a long-lived event stream counts every byte it brings; choose a limit above the largest result you accept:

```ts runnable
import type { Fetch } from '@lugos/mcp'

/** `fetch`, whose response bodies fail once they pass `cap` bytes. */
const capped =
  (fetch: Fetch, cap: number): Fetch =>
  async (input, init) => {
    const response = await fetch(input, init)
    let read = 0
    const body = response.body?.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          read += chunk.byteLength
          if (read > cap) controller.error(new Error(`response over ${cap} bytes`))
          else controller.enqueue(chunk)
        },
      }),
    )
    return new Response(body, { status: response.status, headers: response.headers })
  }

const large = capped(async () => new Response('a'.repeat(100_000)), 64 * 1024)
console.log(await (await large('http://catalogue.test/mcp')).text().catch((error) => `${error}`)) // Error: response over 65536 bytes
```

## Non-goals

- No default server, no default `fetch`, no environment read.
- No stdio transport and no OAuth: credentials go through `headers` or your `fetch`.
- No URL-mode elicitation, sampling or roots requests, resources or prompts, no `tools/list_changed`.
- No telemetry.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.

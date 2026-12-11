# Guide: use the tools of an MCP server with `@lugos/mcp`

This guide connects an agent to a remote MCP server: its tools become ordinary lugos tools, the ones that act on the world wait for a human, and what the server returns stays untrusted content. The reference for every option is the [`@lugos/mcp` README](../../typescript/packages/mcp/README.md).

## The problem

A support team runs a ticketing service that already speaks MCP (version 2026-07-28). It offers `search_tickets` and `close_ticket`. The team wants its assistant to search tickets freely, but closing a ticket must be approved by a person. The server is maintained by another team: its tool annotations are claims, not guarantees.

`connectMcp` discovers the server, lists its tools once and returns them as core `Tool`s. You pass the server's URL and the `fetch` that reaches it; there is no default server and no other way out. An untrusted server's tools are `external`, the strictest effect, and you decide which need approval. The program below builds the server in process with the official MCP server SDK, whose `fetch(Request)` answers over the real HTTP wire with no socket; in production you pass your platform's `fetch` and the server's real URL.

## A complete program

```ts runnable
import { defineAgent } from '@lugos/core'
import { connectMcp } from '@lugos/mcp'
import { fakeModel } from '@lugos/testing'
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'

// The ticketing team's server, in process for this guide.
const open = new Map([['T-17', 'Printer on floor 2 is jammed']])
const ticketing = createMcpHandler(() => {
  const server = new McpServer({ name: 'tickets', version: '1.0.0' })
  server.registerTool(
    'search_tickets',
    { description: 'Search open tickets.', inputSchema: z.object({ text: z.string() }), annotations: { readOnlyHint: true } },
    ({ text }) => ({
      content: [{ type: 'text', text: JSON.stringify([...open].filter(([, title]) => title.toLowerCase().includes(text))) }],
    }),
  )
  server.registerTool(
    'close_ticket',
    { description: 'Close a ticket.', inputSchema: z.object({ id: z.string() }), annotations: { destructiveHint: true } },
    ({ id }) => {
      open.delete(id)
      return { content: [{ type: 'text', text: `${id} closed` }] }
    },
  )
  return server
})

const connection = await connectMcp({
  url: 'http://tickets.test/mcp',
  fetch: (input, init) => ticketing.fetch(new Request(input, init)),
  headers: () => ({ authorization: 'Bearer fake-token' }), // read at each request
  prefix: 'tickets_', // one prefix per server keeps names apart
  effects: { search_tickets: 'read' }, // what we know about this tool, whatever the server claims
  needsApproval: (tool) => tool.name !== 'search_tickets', // everything else waits for a person
})
console.log(connection.tools.map(({ name, effect }) => `${name}: ${effect}`))
// [ 'tickets_search_tickets: read', 'tickets_close_ticket: external' ]

const assistant = defineAgent({
  name: 'support',
  instructions: 'Help the support team with tickets.',
  model: fakeModel([
    [
      { type: 'tool-call', callId: 'c1', name: 'tickets_search_tickets', input: '{"text":"printer"}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ],
    [
      { type: 'tool-call', callId: 'c2', name: 'tickets_close_ticket', input: '{"id":"T-17"}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ],
    [
      { type: 'text-delta', delta: 'Ticket T-17 is closed.' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ],
  ]),
  tools: connection.tools,
  budget: { maxSteps: 4 },
})

// The search runs at once; the close interrupts the run.
const paused = await assistant.run('The printer on floor 2 works again, close its ticket.').result
console.log(paused.stopReason, open.has('T-17')) // interrupted true
if (paused.state === undefined) throw new Error('an interrupted run carries its state')

// A person reviews the request: the tool call and its effect.
const [request] = paused.state.approvals
console.log(request?.call?.name, request?.call?.input, request?.effect) // tickets_close_ticket {"id":"T-17"} external

const resumed = await assistant.run(undefined, {
  resume: paused.state,
  approvals: { [request?.requestId ?? '']: { answer: 'approved' } },
}).result
console.log(resumed.stopReason, resumed.output, open.has('T-17')) // end Ticket T-17 is closed. false
await connection.close()

if (open.has('T-17')) throw new Error('the approved close did not reach the server')
```

## The steps

1. **The server.** Any MCP 2026-07-28 server over HTTP works. Here `createMcpHandler` from the official server SDK builds one in memory; its `fetch` method answers a `Request` like the real endpoint would.
2. **`connectMcp`.** It discovers the server, checks the protocol version (no fallback), lists every page of tools once and resolves with `{ tools, close }`. `fetch` is required: nothing reaches the network except your URL through your `fetch`. Credentials go in the `headers` callback, read at each request, so a rotated token is picked up without reconnecting.
3. **Names.** Each tool is named `prefix + MCP name`, never rewritten. `defineAgent` refuses two tools with one name, so the prefix also stops a remote tool from shadowing one of yours.
4. **Effects and approval.** The server is not trusted (`trust` defaults to `false`), so its annotations change nothing and both tools would be `external`. `effects` pins `search_tickets` to `read` from your own knowledge. lugos sets no approval policy: `needsApproval` is yours, here "everything not known to be a read".
5. **The run.** The model's first tool call runs at once and its result reaches the model as a `tool` part: untrusted content, like anything the server sends. The second tool call needs approval, so the run ends `interrupted` with a JSON-safe state holding one `ApprovalRequest` with the tool call and its `effect`.
6. **The resume.** `run(undefined, { resume, approvals })` answers the request by its `requestId`. The approved tool call goes to the server; the model then writes its answer. The resume could happen in another process after a new `connectMcp`: nothing is kept in memory across the interrupt.
7. **Closing.** `close()` ends the session with the server.

When a server answers a tool call with questions (`input_required`), each form question becomes an elicitation request and the run interrupts the same way; the README shows that round trip.

### Propagate trace context to the server

The HTTP `headers` of a connection cover the HTTP exchange only. The context of one tool call travels in the request's `params._meta`, which `meta` fills: it is read with the tool call's context at each `tools/call`, every input-required round included. With a trace carrier of `@lugos/otel` in the run context ([otel guide](otel.md)), the server sees the run's `traceparent`, parented to the agent span. A key the protocol reserves (`progressToken`, or one whose prefix has `modelcontextprotocol` or `mcp` as its second label, such as `io.modelcontextprotocol/` or `dev.mcp/`) ends the tool call `tool_failed` with a message naming it, and nothing is sent. Without `meta`, lugos adds no `_meta` key.

```ts runnable
import { defineAgent } from '@lugos/core'
import { connectMcp } from '@lugos/mcp'
import { type TraceCarrier, traceCarrier, tracedAgent } from '@lugos/otel'
import { fakeModel } from '@lugos/testing'
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'
import { isSpanContextValid, type TextMapPropagator, trace } from '@opentelemetry/api'
import { TracerProvider } from '@opentelemetry/sdk-trace'

// The server, in process; the fetch below records the _meta of each tools/call.
const sent: unknown[] = []
const handler = createMcpHandler(() => {
  const server = new McpServer({ name: 'tickets', version: '1.0.0' })
  server.registerTool('count_tickets', { description: 'Counts open tickets.', annotations: { readOnlyHint: true } }, () => ({
    content: [{ type: 'text', text: '3' }],
  }))
  return server
})
const fetch = async (input: string | URL | Request, init?: RequestInit) => {
  const request = new Request(input, init)
  const text = await request.clone().text()
  const message = text === '' ? {} : JSON.parse(text)
  if (message.method === 'tools/call') sent.push(message.params?._meta?.traceparent)
  return handler.fetch(request)
}

// Your propagator, as in the otel guide.
const w3c: TextMapPropagator = {
  inject(context, carrier, setter) {
    const span = trace.getSpanContext(context)
    if (span !== undefined && isSpanContextValid(span)) setter.set(carrier, 'traceparent', `00-${span.traceId}-${span.spanId}-01`)
  },
  extract: (context) => context,
  fields: () => ['traceparent'],
}
type Session = { readonly carrier: TraceCarrier }
const isSession = (value: unknown): value is Session => typeof value === 'object' && value !== null && 'carrier' in value

const connection = await connectMcp({
  url: 'http://tickets.test/mcp',
  fetch,
  effects: { count_tickets: 'read' },
  // The tool context holds the run's context, as you passed it.
  meta: ({ context }) => (isSession(context) ? context.carrier.headers() : {}),
})
const agent = tracedAgent(
  defineAgent<Session>({
    name: 'support',
    model: fakeModel([
      [{ type: 'tool-call', callId: 'c1', name: 'count_tickets', input: '{}' }, { type: 'finish', finishReason: { unified: 'tool-calls' } }],
      [{ type: 'text-delta', delta: 'Three tickets are open.' }, { type: 'finish', finishReason: { unified: 'stop' } }],
    ]),
    tools: connection.tools,
    budget: { maxSteps: 2 },
  }),
  { tracer: new TracerProvider().getTracer('app'), carrier: ({ context }) => context?.carrier },
)
await agent.run('How many tickets are open?', { context: { carrier: traceCarrier(w3c) } }).result
await connection.close()
console.log(sent) // [ '00-<trace id>-<agent span id>-01' ]
if (typeof sent[0] !== 'string' || !sent[0].startsWith('00-')) throw new Error('no trace context sent')
```

The client SDK adds its own `io.modelcontextprotocol/` keys to `_meta` too. Whatever your propagator writes, `baggage` included, leaves the process with the request.

### In Python and Rust

The Python and Rust implementations hold the same client with the same rules. Each takes the caller's `HttpTransport` where the reference takes `fetch`, and writes the 2026-07-28 wire itself, with no SDK: every request goes through that transport, the server's questions become interrupts that a resume answers, in this process or another, and a run the reference interrupted resumes in either language. Like the reference, neither follows a redirect: a 3xx answer is `mcp_unavailable` at connection and `tool_failed` during a tool call, which holds for a transport that returns redirects rather than following them (the closed divergence [D-51](../../conformance/divergences.md) records when they differed).

- **Python** ([`lugos-mcp`](../../python/mcp/README.md), `lugos.mcp`, wave 4): `await connect_mcp(url=..., transport=..., headers=..., prefix=..., include=..., trust=..., effects=..., needs_approval=..., max_rounds=10)` returns an `McpConnection` with `tools` and `close()`.
- **Rust** ([`lugos-mcp`](../../rust/mcp/README.md), wave 4; not published yet, so it installs from the repository: `cargo add --git https://github.com/belenos-org/lugos lugos-mcp`): `connect_mcp(options).await` returns an `McpConnection` with `tools`, a `Vec<Arc<dyn Tool>>` for `AgentOptions::tools`, and `close()`. Start from `McpOptions::new(url, transport)` and assign `headers`, `prefix`, `include`, `trust`, `effects`, `needs_approval`, `max_rounds` and `meta`; the callbacks are `Arc`s, and `needs_approval` gives each listed tool its own policy from what the server declares (`McpToolInfo`). `McpOptions` is generic over your run context, `()` by default: write its type when nothing else fixes it. The transport is `lugos_core::HttpTransport`, the trait `lugos-provider-http` re-exports, so your provider's transport serves here too; `UreqTransport` (feature `ureq`) returns redirects, so the refusal holds with it.

  ```rust
  use lugos_core::{Effect, ToolContext};
  use lugos_mcp::{McpOptions, McpToolInfo, NeedsApproval, connect_mcp};
  use serde_json::Value;
  use std::sync::Arc;

  // `transport` is your Arc<dyn HttpTransport>; `token` reads your current credential.
  let mut options: McpOptions = McpOptions::new("https://tickets.example/mcp", transport);
  options.headers = Some(Arc::new(|| vec![("authorization".to_owned(), format!("Bearer {}", token()))]));
  options.prefix = "tickets_".to_owned();
  options.effects.insert("search_tickets".to_owned(), Effect::Read);
  options.needs_approval = Some(Arc::new(|tool: &McpToolInfo| {
      let ask = tool.name != "search_tickets"; // everything else waits for a person
      let needs: NeedsApproval<()> = Arc::new(move |_: &Value, _: &ToolContext| ask);
      needs
  }));
  let connection = connect_mcp(options).await?;
  // Give `connection.tools` to your agent; an interrupted run resumes with `agent.resume`.
  connection.close();
  ```

  lugos has no executor in Rust and a request has no signal: an aborted run ends at once, and the `tools/call` in flight is dropped with its future, when you drive `RunHandle::residual()` (the tool call then ends `tool_failed`, discarded) or drop it. A URL whose scheme is not `http` or `https`, or whose host is not ASCII or has an `xn--` label, is `config_invalid` before any request (divergence [D-55](../../conformance/divergences.md)).

## Failure cases

Connection problems reject `connectMcp`, because there are no tools to give. Once connected, every tool failure is a value the model receives:

```ts runnable
import { defineAgent, LugosConfigError, LugosError } from '@lugos/core'
import { connectMcp } from '@lugos/mcp'
import { fakeModel } from '@lugos/testing'
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'

// An unreachable server: connectMcp rejects with mcp_unavailable.
try {
  await connectMcp({ url: 'http://down.test/mcp', fetch: () => Promise.reject(new TypeError('connection refused')) })
} catch (error) {
  console.log(error instanceof LugosError && error.code) // 'mcp_unavailable'
}

const handler = createMcpHandler(() => {
  const server = new McpServer({ name: 'odd', version: '1.0.0' })
  server.registerTool('reports.export', { description: 'A name lugos cannot keep.' }, () => ({ content: [] }))
  server.registerTool('quota', { description: 'Always fails.' }, () => ({
    content: [{ type: 'text', text: 'quota exceeded' }],
    isError: true,
  }))
  server.registerTool('wipe', { description: 'Deletes everything.' }, () => ({ content: [{ type: 'text', text: 'wiped' }] }))
  return server
})
const fetch = (input: RequestInfo | URL, init?: RequestInit) => handler.fetch(new Request(input, init))

// A tool name outside ^[a-zA-Z0-9_-]{1,64}$ is refused, never rewritten…
try {
  await connectMcp({ url: 'http://odd.test/mcp', fetch })
} catch (error) {
  console.log(error instanceof LugosConfigError) // true: the message names reports.export
}
// …unless you drop it with include.
const connection = await connectMcp({
  url: 'http://odd.test/mcp',
  fetch,
  include: (tool) => tool.name !== 'reports.export',
  needsApproval: () => true,
})

const agent = defineAgent({
  name: 'odd',
  model: fakeModel([
    [
      { type: 'tool-call', callId: 'c1', name: 'quota', input: '{}' },
      { type: 'tool-call', callId: 'c2', name: 'wipe', input: '{}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ],
    [
      { type: 'text-delta', delta: 'I could not do it.' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ],
  ]),
  tools: connection.tools.map((tool) => (tool.name === 'quota' ? { ...tool, needsApproval: false } : tool)),
  budget: { maxSteps: 4 },
})
const paused = await agent.run('Clean up.').result
const request = paused.state?.approvals[0]
const resumed = agent.run(undefined, {
  ...(paused.state && { resume: paused.state }),
  approvals: { [request?.requestId ?? '']: { answer: 'denied', reason: 'never wipe' } },
})
for await (const event of resumed) {
  if (event.type === 'tool.result') console.log(event.result.name, event.result.kind, event.result.output)
  // wipe denied { code: 'denied', message: 'never wipe' }
}
console.log(paused.state?.toolResults.map((result) => `${result.name}: ${result.kind}`)) // [ 'quota: error' ]
await connection.close()
```

- **`mcp_unavailable`** (`LugosError`): the server cannot be reached, answers with a redirect, or does not speak MCP 2026-07-28. `connectMcp` rejects; nothing is retried, and no redirect is followed, even on the server's origin.
- **`LugosConfigError`**: invalid options, a tool name outside `^[a-zA-Z0-9_-]{1,64}$`, a name listed twice, or an `effects` key naming no listed tool. Drop an unusable tool with `include`.
- **`tool_failed`**: the server returned `isError: true`, a protocol or transport error happened, the server answered with a redirect (never followed), or a server question could not be answered (a URL-mode elicitation, too many rounds). The model receives the server's text as an error tool result, and the run goes on.
- **`input_invalid`**: the model's arguments are not a JSON object; nothing is sent.
- **Denied**: a person denied the tool call; the server is never called and the model receives the reason. Write reasons for the model, not for the server.
- **`aborted`**: an aborted run aborts the request in flight.
- **Untrusted definitions**: a tool's `description` and `inputSchema` reach the model as tool definitions. Text planted there is not contained by the `user` and `tool` rule; filter tools with `include` when a server is not yours.

## Next guide

You can now serve agents and give them remote tools. The [otel guide](otel.md) shows what they do in production: spans for runs, model calls and tool calls, without message content unless you turn it on.

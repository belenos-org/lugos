# ADR 0010 — Standards interop: the MCP client and OpenTelemetry spans (M6)

- **Status:** Accepted (agent, under the delegation, 2026-12-02, after an independent review and its delta review: approve with changes C1 to C11, applied; the maintainer said yes to D1 to D4: "Dépendances! oui"). Proposed (agent, 2026-12-02), revised the same day after an independent review ("revise": B1, B2, I1 to I11, M1 to M15, all applied), then a delta review ("approve with changes": C1 to C11, all applied; see *Revision of 2026-12-02*). It named four dependencies (D1 to D4, section 9) that no approved specification or ADR named, so it waited for the maintainer's yes on them.
- **Decider:** the agent, under the delegation of 2026-11-29 (19:33), for every choice but the dependencies; the maintainer for D1 to D4 (AGENTS.md, "Ask before acting").
- **Sources:**
  - [roadmap row M6](../context/plan.md#milestones-and-exit-criteria) and the [M6 specification](../context/plan.md#m6--specification);
  - [decisions](../context/decisions.md) 11:05 of 2026-11-30 (re-baselined roadmap, standards of the Agentic AI Foundation), 08:10 of 2026-12-01 (ADR 0009) and 22:43 of 2026-12-01 (M6 research);
  - [ADR 0001](0001-foundations.md) (package rules, section 7), [ADR 0002](0002-core-runtime-and-provider-contract.md) (events, `run.started` first), [ADR 0003](0003-code-and-test-architecture.md) (layers, test doubles only for lugos ports), [ADR 0004](0004-tools-retrieval-approvals-scorers.md) (tools, effects, approvals), [ADR 0006](0006-protocols-and-elysia.md) (flat protocol packages), [ADR 0007](0007-trusted-conversation.md) (form elicitation, section 4), [ADR 0008](0008-durable-runs.md) (journal, attempt rule; section 9, the mid-tool interrupt left to M6), [ADR 0009](0009-core-size-target.md) (at most 250 core lines for M6 to M8);
  - the M6 research of 2026-12-01 by three independent workers (MCP client, OpenTelemetry, core seams), kept in private notes, with these primary sources:
    - MCP specification 2026-07-28, repository `modelcontextprotocol/modelcontextprotocol` `main` (pages identical to the published ones on 2026-12-01): `mrtr.mdx` lines 7-31, 126-178, 210-257; `server/tools.mdx` lines 309-312; `schema.ts` lines 205-216, 584-610, 1853, 1905-1957;
    - npm `@modelcontextprotocol/client`, `/server` and `/core` 2.4.0 (2026-10-23, Apache-2.0), read and run on Node 22 and Bun with a `fetch` that throws;
    - `modelcontextprotocol/conformance`, npm `@modelcontextprotocol/conformance` 0.2.0-alpha.12 (2026-10-01), `requirements/2026-07-28.yaml`; the TypeScript SDK's own conformance run at `46d9c99` (2026-10-20, empty expected-failure lists);
    - `open-telemetry/semantic-conventions-genai` tag `v0.1.0` (2026-11-21): `docs/gen-ai/gen-ai-agent-spans.md` 168-497, `client-inference.md` 42-126, `execute-tool.md` 28-173, `gen-ai-spans.md` ("Content capture configuration"), `mcp.md` 113-350;
    - npm `@opentelemetry/api` 1.10.0 and `@opentelemetry/sdk-trace` 3.1.1 (Apache-2.0); `opentelemetry-js-contrib` `GUIDELINES.md` (`dad17757b`, line 51).

## Context

The roadmap asks M6 for `@lugos/mcp`, a client of MCP 2026-07-28 on the official TypeScript client SDK, and `@lugos/otel`, spans that follow pinned GenAI semantic conventions. Its exit criteria: the MCP client passes the applicable official conformance scenarios against an in-process server built with the official server SDK; tool annotations map to effects; a server elicitation goes through an interrupt and a resume; spans follow the pinned conventions; with OTel disabled, 0 spans and 0 exports; message content is off by default.

The research found, at `5828121`:

- **MCP 2026-07-28 has no server-to-client requests.** A server that needs input during `tools/call` answers the call itself with `resultType: "input_required"`, `inputRequests` (each an `elicitation/create`, `sampling/createMessage` or `roots/list` request) and an optional opaque `requestState`; the initial request is over (`mrtr.mdx:126-178, 210`). The client **retries the original request** with `inputResponses` and the exact `requestState`, under a new JSON-RPC id; the two requests are independent, with no session (`:221, 254-256, 29-31`). Servers "MUST NOT assume that clients will fulfill the `inputRequests` or retry" (`:247`), and SHOULD give `requestState` a short expiry (`:236`). Answering after a process restart therefore works: the continuation is plain JSON. The research ran it: client 1 got `input_required`, saved it and closed; a new client 2 retried and the tool completed.
- **The official client SDK 2.4.0 fits lugos's seams.** It speaks the modern era only when asked (`versionNegotiation: { mode: { pin: '2026-07-28' } }`; the default is the legacy handshake); `StreamableHTTPClientTransport` takes an injected `fetch`; with `inputRequired: { autoFulfill: false }`, the request option `allowInputRequired: true` returns the raw `InputRequiredResult` instead of answering it in memory; the main entry imports no `node:*` (only the separate `./stdio` export does); no telemetry; every request goes through the caller's `fetch`. It writes `console.debug` and `console.warn` on its own in a few cases. Its production tree is 13 packages, all MIT, ISC or Apache-2.0, with **zod 4.6.7 at runtime**; it bundles ajv, ajv-formats, fast-uri (BSD-3-Clause) and others without their notices.
- **Only `callTool` mirrors `x-mcp-header` parameters** (SEP-2243). A second offline run on 2026-12-02, against an in-process server built with the server SDK, with a tool declaring `x-mcp-header: 'Env'` and an `outputSchema`, showed (private notes, `mcp-smoke/smoke-{request,headers,tooldef}`):
  - `client.request({ method: 'tools/call', ... }, { allowInputRequired: true })` sends no `Mcp-Param-Env` header, and the server rejects the call (`-32020`, "the request headers and body disagree");
  - `client.callTool(params, { allowInputRequired: true })` mirrors the header, but throws on an `InputRequiredResult` of a tool that has an `outputSchema` ("has an output schema but did not return structured content");
  - `client.callTool(params, { allowInputRequired: true, toolDefinition })`, with the listed tool **without its `outputSchema`**, mirrors the header, returns the `InputRequiredResult`, and completes the retry; the client then does not validate `structuredContent` (the SDK server validated its own output in that run).
- **The server SDK has a Web-standard face**, `createMcpHandler(factory).fetch(Request) => Promise<Response>`: a client whose `fetch` calls it talks to a real in-process server over the real HTTP wire (headers, SSE framing), with no socket. ag-ui's tests already use that pattern with the official AG-UI client.
- **The official conformance harness cannot test a library in-process.** It starts its own scenario server (SDK v1 and express on `localhost:0`), spawns the client as a subprocess and writes `checks.json`; 0.2.0-alpha.12 is a prerelease with 114 packages. The required client scenarios for 2026-07-28 are `tools_call`, `request-metadata`, `sep-2322-client-request-state` (the MRTR client scenario), `http-standard-headers`, `http-custom-headers`, `http-invalid-tool-headers`, `json-schema-ref-no-deref`, and ~~26~~ 25 `auth/*` scenarios (amended 2026-12-02). The SDK passes all of them upstream.
- **Annotations are untrusted.** "Clients MUST consider tool annotations to be untrusted unless they come from trusted servers" (`server/tools.mdx:309-312`); the defaults are `readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: false`, `openWorldHint: true` (`schema.ts:1922-1957`).
- **The core cannot interrupt from inside `execute` today.** A tool asks before it runs, through the static `Tool.elicitation(input)` (ADR 0007, section 4); `ctx.answer` is set only after such an ask. In a durable run, a `write` or `external` call's begin is saved before `execute` (ADR 0008, section 4), so a call that returned "I need an answer" would leave a begun journal entry without outcome, and `gate` would read it as an **unknown outcome** on resume (`transition.ts:669`) instead of re-running it with the answer.
- **The GenAI conventions moved** to `open-telemetry/semantic-conventions-genai`, whose only release is `v0.1.0`; every GenAI attribute is *Development*; there is no schema URL and no npm package of constants, and the constants left in `@opentelemetry/semantic-conventions` 1.45.0 are deprecated and frozen at the old names. The conventions define `invoke_agent` (INTERNAL), `chat {model}` (CLIENT, `gen_ai.provider.name` required) and `execute_tool {name}` (INTERNAL) spans; content attributes are opt-in, "SHOULD NOT [be captured] by default", with a configuration option whose values are `NO_CONTENT`, `SPAN_ONLY`, `EVENT_ONLY` and `SPAN_AND_EVENT`; metrics are all Recommended.
- **`@opentelemetry/api` has no side effect on import** and is a no-op until a provider is registered; it has no dependency and no `node:*` import. OTel's own guideline asks instrumentations to take it as a **peer** with a caret range. A provider built with `@opentelemetry/sdk-trace` and never registered works through `provider.getTracer()` and leaves `globalThis` untouched. The SDK reads a numeric time that is not larger than `performance.now()` as performance-relative, so times from a test clock must be passed as `HrTime`.
- **Events lack** timestamps (the observer times spans at pull time), the model and provider names (only `ModelPort.id`, `provider:model`, on the port), finish reasons and the conversation id. `Agent` is only `{ name, run }`, so a wrapper agent sees each run's input and options.
- **Sizes** (non-test lines, 2026-12-01): core 2,017 of 2,300, with at most 250 lines for M6 to M8 (ADR 0009); `hitl` 878 of 900.

## Decisions

### 1. `@lugos/mcp` uses the official client SDK, wrapped

- **A new flat package `@lugos/mcp`** (ADR 0006's rule for protocol packages), depending on `@lugos/core`, `@lugos/hitl` (section 4) and `@modelcontextprotocol/client` **2.4.0, pinned exactly** (D1). It imports only the SDK's main entry, never `./stdio`: the package stays Web-standard, and stdio servers are out of scope for M6.
- **No SDK or zod type reaches its public API.** `api/mcp.d.ts` names lugos types only, so an SDK upgrade changes no public type. lugos's own source never imports zod; zod is a runtime dependency only through the SDK.
- **The protocol version is pinned to 2026-07-28**, without fallback to the legacy handshake: the roadmap names that version, and a fallback would double the behaviour to test. A server that speaks only older versions fails at connection (section 2).
- **The SDK's automatic answering is off** (`autoFulfill: false`); every `tools/call` goes through `callTool(params, { allowInputRequired: true, toolDefinition, signal })`, where `toolDefinition` is the listed tool without its `outputSchema`, so an `InputRequiredResult` reaches lugos as a value (section 4) and the `x-mcp-header` mirroring holds (Context). `request()` is never used for `tools/call`: it skips the mirroring. Passing `toolDefinition` has two side effects, accepted: the SDK no longer evicts its tool cache, lists again and retries once on a header-mismatch error (`-32020`), which becomes a `tool_failed` value (tools are listed once anyway, assumption 3); and, as without it, the SDK mirrors no header when it detects a browser.
- **`structuredContent` is not validated against `outputSchema` by the client in M6**: the SDK's validation throws on an `InputRequiredResult`, and lugos ships no JSON Schema validator. MCP says clients SHOULD validate; the result is untrusted content in a `tool` part either way, and the README says so. Validation can return when the SDK validates only complete results.
- **The SDK's console output is accepted and documented.** It cannot be injected; it sends nothing anywhere, so the "no telemetry" promise holds.
- **Licence note** for the maintainer: the SDK's `LICENSE` describes a move from MIT to Apache-2.0 (code under either, documentation under CC-BY-4.0), and its bundle omits the notices of the MIT and BSD-3-Clause code it embeds. Every licence is on the allow-list; lugos ships no bundle, so it redistributes nothing of the SDK. Recorded, not blocking.

### 2. The connection: explicit, caller-supplied, no default

```ts
function connectMcp(options: McpOptions): Promise<McpConnection>

type McpOptions = {
  readonly url: string | URL                 // required: no default server
  readonly fetch: Fetch                      // required: the caller's, the only way out
  readonly headers?: () => Readonly<Record<string, string>>  // read at each request (credentials)
  readonly prefix?: string                   // prepended to every tool name
  readonly include?: (tool: McpToolInfo) => boolean          // default: every listed tool
  readonly trust?: boolean | ((tool: McpToolInfo) => boolean)  // default false (section 3)
  readonly effects?: Readonly<Record<string, Effect>>          // per-tool override, by MCP name
  readonly needsApproval?: (tool: McpToolInfo) => Tool['needsApproval']
  readonly maxRounds?: number                // default 10 (section 4)
}
type McpConnection = {
  readonly tools: readonly Tool[]            // listed once, at connection
  close(): Promise<void>
}
```

- The caller constructs and passes everything that reaches the network: the URL, the `fetch` (required: unlike the provider, no default, so the only path out is the caller's and every branch is testable offline), and optionally a `headers` callback read at each request, as `apiKey: () => string` is for the provider. There is no default server, no OAuth (section 8) and no environment read. `connectMcp` takes no signal: a tool call uses the run's signal.
- `connectMcp` discovers the server and lists every tool (all pages) **once**, then returns plain core `Tool`s; it rejects with `LugosError` code `mcp_unavailable` when the server cannot be reached or does not speak 2026-07-28, and `LugosConfigError` for invalid options or tool names (below). A run never lists tools: the tool set is fixed at `defineAgent` (core `AgentConfig.tools`), so tools are listed before the agent is defined. On a resume or a recovery, the application connects again; a tool the server no longer lists ends that tool call with a `tool_failed` value, as for any missing tool.
- **Selection.** `include` sees each listed tool's `McpToolInfo` and keeps or drops it; a dropped tool is not checked, so a server with one unusable tool stays usable.
- **Names.** A kept tool's name is `prefix + MCP name`. A name outside `^[a-zA-Z0-9_-]{1,64}$` (MCP allows `.` and `/`) or two equal names make `connectMcp` reject with `LugosConfigError`, naming the tool: lugos does not rewrite names silently, since the model and the approval policies see them; the caller drops such a tool with `include`.
- **Duplicate names across tool sources are refused by the core.** `defineAgent` throws `LugosConfigError` when two tools share a name (section 7). Without it, a server listing `publish` beside the application's own `publish` would take the model's calls, with its own effect, depending on array order: before M6 every tool was the caller's code, M6 lets a remote party name tools. The README still advises one prefix per server.
- **Tools.** Each `Tool` has the server's `description` and its `inputSchema` verbatim (never dereferenced: the `json-schema-ref-no-deref` scenario), no `validate` (the server validates; its error comes back as a value), the effect and `idempotent` of section 3, `needsApproval` from the caller's option, and an `execute` that calls `callTool` as section 1 says, with the parsed input and the run's `signal`, and returns:
  - `structuredContent` when present, else the `content` array, as JSON (untrusted content, in the `tool` part);
  - `toolError('tool_failed', text)` for `isError: true`, a protocol error or a transport error, as values; an aborted signal rejects as the core expects.
- **Not `@lugos/tools`.** `defineTool` requires a validator, and a pass-through validator would only add a dependency edge for `timeoutMs` and `maxResultBytes`, which no M6 criterion asks for. The caller can wrap the returned tools.

### 3. Annotations map to effects; only trust relaxes a safeguard

| What the server declares | Trusted | Untrusted or absent |
|---|---|---|
| `readOnlyHint: true` | `effect: 'read'` | `external` |
| otherwise, `openWorldHint: false` | `effect: 'write'` | `external` |
| otherwise | `effect: 'external'` | `external` |
| `idempotent` | `true` when `readOnlyHint !== true` and `idempotentHint === true` | absent (not idempotent) |

- `trust` defaults to `false`, so an untrusted server's tools are `external` and not idempotent: the specification's defaults, and the strictest lugos effect, which the examples gate behind approval. Trust is the caller's decision, per server or per tool (`McpToolInfo` holds the server-declared name, title, description and annotations).
- `effects` overrides the effect of a named tool whatever the trust, so a caller can pin a tool it knows without trusting the server's other claims; an `effects` key that names no listed tool rejects with `LugosConfigError`.
- `destructiveHint` and the other annotations reach the caller only through `McpToolInfo`, for its `needsApproval` option. lugos sets no approval policy.
- A durable run journals MCP tools like any `write` or `external` tool (ADR 0008): an untrusted MCP tool whose outcome is unknown after a crash interrupts for a human.
- **The idempotency key is not sent to the server**: MCP has no field for it. A trusted server that declares `idempotentHint` deduplicates by its arguments, not by lugos's key.
- **Tool definitions are a third channel of untrusted content.** An untrusted server's `description` and `inputSchema` reach the model as tool definitions, which are neither `user` nor `tool` parts, so instructions planted there are not contained by AGENTS.md's rule. lugos adds no filter (a policy); `include` and wrapping the returned tools are the caller's means, and the README says so.

### 4. A server elicitation is an interrupt; the resume calls the tool again

The roadmap's "a server elicitation goes through an interrupt and a resume" and ADR 0008, section 9's mid-tool interrupt reduce to **re-running the same tool call on resume with the answer and an opaque carry-over**, because MCP 2026-07-28 answers an elicitation by retrying the request. No promise is kept across the interrupt.

**Core** (estimated 35 to 46 lines with ADR 0009's ×1.4, the whole of section 7's table):

- `toolElicitation(elicitation: Elicitation, carry?: JsonValue): ToolElicitation` and `isToolElicitation(value)`: a value a tool **returns** from `execute` to ask the user, branded like `toolError` (a plain object with the same keys is a value, not an ask).
- The shell turns that returned value into the existing `approval` outcome, with `elicitation` and `carry`. `settleTool` copies `carry` into the `ApprovalRequest` (`carry?: JsonValue`), which the serialized state already carries verbatim. `afterTool` is not consulted for an ask.
- On resume, an approved elicitation request re-runs the call with the same `callId`, the same `idempotencyKey`, `ctx.answer` set to the answer's `content` and `ctx.carry` set to the request's `carry` when it has one (`resume()` does not tell a returned ask from a static elicitation, and need not). `ctx.answer` holds only the latest answer: a tool that asks several times keeps earlier answers in its `carry`. A denied request ends the call `denied` and sends the denial (`reason`, `action`) to the model, as for a static elicitation: the server is not called again, which `mrtr.mdx:247` allows (assumption 2).
- **The attempt rule, extended.** An approved elicitation request, static or returned, stamps the call's attempt with its `requestId`, as an approved unknown outcome does (ADR 0008, section 4); for a static elicitation, asked before any begin, the stamp only adds `attempt` to the call's later `begin` entry and changes no behaviour. The begun journal entry left by the asking execution therefore does not read as an unknown outcome: the call runs again, and its new begin carries `attempt: requestId`. A crash during that re-run finds the stamped entry and raises an unknown-outcome request, so one human answer still allows one attempt. Each round of a multi-round ask is a new `requestId`, hence one attempt per round; the key stays the same across rounds, which suits MCP's retry of the same request.
- **What a retry after a crash knows.** An approved unknown-outcome retry (raised by a crash during an asked re-run, or by a crash after the ask returned and before the interrupt save) and the recovery of an idempotent tool run **without `answer` and `carry`**: the unknown-outcome request carries neither, and `begin` drops them. The tool starts over; an MCP tool sends a fresh `tools/call` and the server asks again from its first round, so the human may answer a question twice. This is safe and keeps the core unchanged; carrying them through would cost about 2 lines and no criterion asks for it.
- `carry` is server state: it never reaches a client. `@lugos/ag-ui` maps only the request's `elicitation`, `effect`, `call` and `outcomeUnknown`, `ApprovalRecord` is built field by field, and Elysia rebuilds requests from records; the criteria check that no AG-UI frame and no Elysia response (including `GET /approvals`) carries it. It **is** stored at rest, in the serialized run state that the approval store's `saveRun` and the run store hold, and an MCP `requestState` may act as a short-lived credential: the READMEs say that stores of run state are sensitive, and that a raw `AgentEvent` stream (whose `interrupt` events hold the whole state) must not be sent to a client.

**`@lugos/mcp`:**

- `execute` sends `tools/call` through `callTool` as section 1 says. On `InputRequiredResult`:
  - an `elicitation/create` request in form mode is checked with `@lugos/hitl`'s form check (ADR 0007, section 4: MCP's primitive and enum schemas only), applied to `{ message, requestedSchema }` picked from its params, and returned as `toolElicitation({ message, requestedSchema }, carry)`, with `carry = { requestState?, key, pending, collected, round }`;
  - **several `inputRequests` in one result**: one interrupt per request, in key order; the answers are gathered in `carry.collected`, and the server is retried only once all are answered;
  - **no `inputRequests`**: the request is retried at once with the `requestState` alone (`mrtr.mdx:251-252`);
  - `round` counts the server's `InputRequiredResult`s, the immediate retries included, and not the local interrupts of one result; past `maxRounds`, the call ends with `tool_failed`;
  - a URL-mode elicitation, a `sampling/createMessage` or a `roots/list` request, or a form schema that fails the check end the call with `toolError('tool_failed', reason)` and no interrupt. The client declares only the form `elicitation` capability, so a conforming server never sends the others (`mrtr.mdx:246`).
- The elicitation's `message` is the server's own text; the tool name (and its prefix) in the request is the only mark of which server asks, which the README says (MCP asks clients to make the asking server clear).
- On the re-run, `execute` retries `tools/call` with the same arguments, `inputResponses` (`{ action: 'accept', content }` per key) and the exact `requestState` when there was one; never a `requestState` when there was none (`:254-255`). The SDK gives each request a new JSON-RPC id.
- The answer is checked against the form again before it is sent (`checkElicitation`), as the `ask` tool does: defence in depth for a store written without the desk. The server's answer to a retry may be another `InputRequiredResult` (a new round) or an error, both values; an expired `requestState` is the server's error, a `tool_failed` value.
- **`@lugos/hitl` exports the form check** used above (`parseAsk`, made public as `parseElicitation`), so `@lugos/mcp → @lugos/hitl` is a new graph edge (section 6) and no form code is duplicated. `checkElicitation`, already public, checks an answer against a form, not a form alone: its issues for an invalid form and for a missing answer cannot be told apart.

### 5. `@lugos/otel`: a traced agent, spans as a pure fold over events

```ts
import type { Context as OtelContext, Tracer } from '@opentelemetry/api'

function tracedAgent<C, Output>(agent: Agent<C, Output>, options: TraceOptions): Agent<C, Output>

type TraceOptions = {
  readonly tracer: Tracer                    // required: the caller's, from its own provider
  readonly clock?: Clock                     // default: the package's own system clock
  readonly parent?: OtelContext              // default ROOT_CONTEXT: the agent span's parent
  readonly content?: 'none' | 'span'         // default 'none'
}
```

- **A wrapper agent**, not a hook and not a port wrapper: `tracedAgent` returns an `Agent` whose `run` calls the inner agent and returns a handle that re-yields every event unchanged and records spans. Anything that takes an `Agent` (the AG-UI handler, the Elysia plugin, the desk's resumes) is traced without change.
- **The wrapper owns its iteration** (`run-handle.ts:62-79`: the inner `return()` drains the stream internally, and reading the inner `result` drains it without a consumer):
  - the wrapper passes the inner agent `signal: AbortSignal.any([options.signal, own])` (its own controller; `RunHandle` has no abort method); its `return()` aborts `own` and **keeps pulling** the inner iterator until it ends, folding every event (the `usage` and `run.finished aborted` after a `break` included), then resolves;
  - the wrapper's `result` drives the wrapper's own iteration when nobody iterates it, so a caller that only awaits `result` is traced too; its value is the inner result.
- **The fold is pure** (`domain/spans.ts`): `(state, event, now) → { state, ops }`, with ops `start | set | end` keyed by `agent`, `chat:<step>` and `tool:<callId>`; `runtime/` applies them to the `Tracer`. It is tested exhaustively without an SDK. The default clock is a `Clock` of the package's runtime reading `Date.now()` (the core exports only the type), declared as the package's `ambient` file in the graph.
- **Spans** (conventions `v0.1.0`, pinned as a constant `GEN_AI_SEMCONV = 'v0.1.0'` with ~30 attribute names copied locally; no dependency on `@opentelemetry/semantic-conventions`):
  - `run.started` starts `invoke_agent {agent}` (INTERNAL) with `gen_ai.operation.name`, `gen_ai.agent.name`, `gen_ai.request.model`, `gen_ai.conversation.id` when the run has a conversation, and `lugos.run.id`. The conversation id comes from the run's options: `conversation.id` for a new run, the resumed state's `conversation.id` on a resume;
  - the model id comes from `run.started.model` (section 7). `gen_ai.provider.name` is the part before its first `:` and `gen_ai.request.model` the rest; an id without `:` gives both the whole id (the conventions allow custom provider values); a `run.started` without `model` (a stream built outside the core, such as the AG-UI handler's replay of unrecorded interrupts, which makes no model call) gives neither;
  - `step.started` starts `chat {model}` (CLIENT), child of the agent span, with `gen_ai.provider.name`, `gen_ai.request.model`, `gen_ai.request.stream: true`, `gen_ai.agent.name`, `gen_ai.conversation.id` when known, and `lugos.step`; the first delta **while the span is open** sets `gen_ai.response.time_to_first_chunk` (held text and tool-only replies arrive after the span has ended, and set nothing); the step's `usage` event ends it, with `gen_ai.usage.input_tokens` and `output_tokens` unless the usage is `estimated`. A `usage` with no open `chat` span (a recovered run's charged worst case, before any step) only adds to the totals;
  - `tool.call` starts `execute_tool {name}` (INTERNAL), child of the agent span, with `gen_ai.tool.name`, `gen_ai.tool.call.id`, `gen_ai.tool.type: 'function'`, `gen_ai.agent.name` and `gen_ai.conversation.id` when known; its `tool.result` ends it, with `error.type` set to the error code and status ERROR for `kind: 'error'`, and `lugos.tool.result: 'denied'` with status UNSET for a denial. **A `tool.result` with no open span** (a resumed segment emits no `tool.call`: the call that completes an elicitation is one) starts and ends its `execute_tool` span at that event, with `lugos.resumed: true`;
  - `run.finished` ends every open span, sets the usage totals and `lugos.stop_reason`, status UNSET for every stop reason (they are values); `interrupt` adds `lugos.interrupted` to the open tool spans; `run.error` ends the open spans with `error.type` (its code, else its name) and status ERROR;
  - a resume is a new `invoke_agent` span with the same `lugos.run.id`;
  - **status descriptions and exception events are never built from error messages** (a tool's or a run's message may hold content): only codes and names are recorded;
  - conditionally required attributes that lugos does not set are listed, with their reason, in the conventions fixture of the criteria: `gen_ai.output.type` (deferred: lugos does not tell text from JSON output in events), `gen_ai.request.seed`, `gen_ai.request.choice.count` and `gen_ai.data_source.id` (not in lugos's request or events), `gen_ai.agent.description` (agents have none).
- **Times come from the `Clock`**, passed as `HrTime`; spans are timed when the consumer pulls each event, which the README states (a slow consumer stretches spans).
- **Content is off by default.** `content: 'span'` adds `gen_ai.input.messages` (the run's input) and `gen_ai.output.messages` on the agent span and `gen_ai.tool.call.arguments` and `gen_ai.tool.call.result` on tool spans, as structured values. `gen_ai.system_instructions` is never set: the wrapper does not see the agent's instructions. `EVENT_ONLY` and `SPAN_AND_EVENT` are not offered: GenAI events need the logs API, still in development; the README says the support is partial. No environment variable is read.
- **No global.** `@lugos/otel` never calls `trace.getTracer`, `setGlobalTracerProvider` or `context.active()`; parentage goes through explicit contexts. Without `tracedAgent`, lugos creates no span and exports nothing, even with a provider registered globally.
- **`@opentelemetry/api` is a peer, `^1.9.0`** (D3), so the application keeps one copy and both SDK lines (2.x, api < 1.10; 3.x, api 1.10) work; the root dev copy for tests is 1.10.0 (exact). Structured content attributes need api 1.10 and SDK 3.x; the README says so. Tests use `@opentelemetry/sdk-trace` 3.1.1 (D4), dev only: a fake `Tracer` would be a double of an interface lugos does not own.
- **Out of M6:** metrics (all Recommended), MCP attributes and `traceparent` propagation in `_meta`, finish reasons, response ids, per-call input messages, `gen_ai.output.type`, nesting the provider's HTTP spans.

### 6. Packages, graph and sizes

- **`dependency-graph.json`:** a new entry `@lugos/mcp` (`lugos`: core and hitl; `external`: `@modelcontextprotocol/client`; `test`: testing; layers `domain`, `runtime`; `domain` pure); `@lugos/otel` gains `test` (`@lugos/testing`, and `@lugos/ag-ui` for the served criterion), `layers`, `pure` and `ambient` (its clock) like the other adapters. `design.md` rows follow. These graph changes are this ADR's, not a way to pass a check.
- **Size targets** (`scripts/lib/size.ts`, non-test lines): `mcp` **400** (estimate 260 to 330: connection, selection and listing, the effect mapping, `execute` and its rounds), `otel` **350** (estimate 250 to 300: the fold, the wrapper and its iteration, the clock, the constants).
- Both packages are registered where every package is: the `typecheck` script, `tsconfig.build.json`, `vitest.config.ts` coverage, `size.ts`, the graph, the licence copies.
- **Test servers.** The criteria's server is built with the official server SDK. A behaviour that SDK refuses to produce (a server speaking only an older version, an input request the client did not declare) comes from a `Request => Response` handler written in the test and named as a hand-written wire fixture, like the provider's hand-written cassettes; it is a server, not a double of a lugos dependency, and it never replaces the client SDK.

### 7. Core growth for M6

Three additive changes, counted as ADR 0009 asks (types, shell dispatch, run-state fields; raw lines, then ×1.4):

| Piece | Where | Raw lines |
|---|---|---|
| `toolElicitation`, `isToolElicitation`, `ToolElicitation` (brand, like `toolError`) | `domain/tool-call.ts` | 8–10 |
| `ApprovalRequest.carry` | `domain/decision.ts` | 1 |
| `carry` on the `approval` outcome and on `RunnableToolCall`; `ToolContext.carry` | `domain/transition.ts`, `ports/tool.ts` | 3 |
| Shell: a returned ask becomes the `approval` outcome; `carry` into the context | `runtime/loop.ts` | 3–4 |
| `settleTool` copies `carry`; `resume()` stamps the attempt of an approved elicitation and keeps its `carry`; `gate` passes it | `domain/transition.ts` | 4–6 |
| `run.started.model` (optional in the type, always set by the core) | `domain/events.ts`, `domain/transition.ts` or `runtime/agent.ts` | 3–5 |
| Duplicate tool names refused by `defineAgent` | `runtime/agent.ts` | 2 |
| Exports | `index.ts` | 1–2 |
| **Total** | | **25–33 raw, 35–46 with ×1.4** |

- Adding `run.started.model` changes the expected `run.started` of earlier acceptance and unit tests that compare it exactly (core `text-run`, `interrupt-resume`, `durable-runs`, `recovery`, `unit/transition`); T2 updates them as a recorded consequence of this ADR, not to fit a test, and `design.md`'s event union follows.
- `run.started.model` is optional in the type so that streams built by hand outside the core (the AG-UI handler's replay of unrecorded interrupts, test support in `ag-ui` and `evals`) still compile; the core always sets it. The duplicate-name check is breaking for an agent that listed two tools with one name (the later one silently won): a changeset says so.
- **Cap: 70 core lines for M6**, leaving at least 180 for M7 and M8 (ADR 0009); M7's A2A `INPUT_REQUIRED` reuses the returned-ask seam. **Tripwire:** if the core task adds more than 55 lines, work stops and reports; the target is revisited by ADR, never met by compressing code.

### 8. Conformance: the official scenarios, ported in-process

The roadmap's wording assumed the official harness could run against an in-process server; it cannot (it brings its own server and runs the client as a subprocess). Decision:

- The **applicable client scenarios** of `@modelcontextprotocol/conformance` 0.2.0-alpha.12 for 2026-07-28 are ported as lugos acceptance tests: `tools_call`, `request-metadata`, `sep-2322-client-request-state`, `http-standard-headers`, `http-custom-headers`, `http-invalid-tool-headers` and `json-schema-ref-no-deref`. Each test reproduces its scenario's server behaviour with the **official server SDK** (`createMcpHandler`) behind the client's `fetch`, and asserts each of the scenario's checks, listed with its source in a vendored fixture.
- The ~~26~~ 25 `auth/*` scenarios (amended 2026-12-02) do not apply: `@lugos/mcp` offers no OAuth in M6 (credentials go through `headers` or `fetch`). They are listed in the fixture as not applicable, with the reason.
- The harness itself is not added (a prerelease with 114 packages, loopback servers and subprocesses); adding it later as a gated `ci-local` stage is reversible and needs its own yes.
- **Roadmap amendment:** "passes the applicable official conformance scenarios against an in-process server built with the official server SDK" becomes "passes acceptance tests ported from the applicable client scenarios of the official conformance suite (0.2.0-alpha.12, 2026-07-28), against an in-process server built with the official server SDK". Reported in the milestone report.

### 9. Dependencies (the maintainer's yes)

| # | Package | Kind | Why |
|---|---|---|---|
| D1 | `@modelcontextprotocol/client` 2.4.0 (exact), with 12 transitive packages including zod 4.6.7 at runtime | `dependencies` of `@lugos/mcp` | Named by the roadmap; section 1 |
| D2 | `@modelcontextprotocol/server` 2.4.0 (exact) | root `devDependencies`, where test-only packages live | The in-process server of the criteria (section 8) |
| D3 | `@opentelemetry/api` `^1.9.0` | `peerDependencies` of `@lugos/otel`, and 1.10.0 (exact) in the root `devDependencies` for the tests | Named by `design.md` and the graph; section 5 |
| D4 | `@opentelemetry/sdk-trace` 3.1.1 (exact), with core, resources and semantic-conventions | root `devDependencies` | The test oracle (section 5) |

Every licence in these trees is MIT, ISC, BSD-3-Clause or Apache-2.0. Neither tree contains `@ai-sdk/gateway` or `@vercel/*`. If the maintainer refuses D1, the fallback is a hand-written client of about 500 lines that must follow every revision of the specification: a new ADR.

### 10. Assumptions

1. The roadmap's conformance wording is amended as section 8 says (reversible: the harness can be added later).
2. A denied server elicitation is a denial for the model, and the server is not told; MCP allows it (`mrtr.mdx:247`), and it costs no core line. Forwarding `decline` and `cancel` to the server would re-run the call on a denial: a later, additive change of the same seam.
3. Tools are listed once per connection; `tools/list_changed` is not followed in M6.
4. An approved unknown-outcome retry and an idempotent recovery start the tool over, without `answer` and `carry` (section 4).
5. The client does not validate `structuredContent` in M6 (section 1).

## Alternatives rejected

| Alternative | Why not |
|---|---|
| A hand-written MCP client over `fetch` | Contradicts the roadmap; about 500 lines plus tests to follow every SEP (headers, `requestState`, `x-mcp-header`), where the SDK passes the conformance suite upstream |
| The legacy `@modelcontextprotocol/sdk` 1.x | Pulls express, hono, cors and ajv; speaks only the legacy protocol |
| `mode: 'auto'` version negotiation | Doubles the behaviour to test for servers the roadmap does not target |
| The SDK's in-memory elicitation handlers (`autoFulfill: true`) | An answer held in a closure dies with the process: no interrupt, no durability |
| A truly suspended tool call kept across the interrupt | Needs a non-JSON continuation in a registry or a closure, dies with the process, conflicts with the save order and the journal; 110 to 170 core lines |
| Trusting annotations by default | The specification forbids it for untrusted servers; `readOnlyHint` would turn off every safeguard |
| Building MCP tools with `@lugos/tools` | Needs a pass-through validator and an edge for options no criterion needs |
| Duplicating the form check in `@lugos/mcp` | About 120 lines that would drift from the `ask` tool's |
| Running the official conformance harness in CI | A prerelease of 114 packages, loopback servers and subprocesses, and it cannot test the library in-process |
| Spans from wrapped `ModelPort` and `Tool.execute` | Exact timings, but a second source of truth beside the event stream ("results derive from events") and a wrapper per tool |
| `@opentelemetry/api` as a regular dependency | A second copy silently falls back to no-op; OTel's guideline asks for a peer |
| No OTel dependency (a structural tracer type) | Parentage needs `trace.setSpan` and the private context key |
| `@opentelemetry/semantic-conventions` for the names | Its GenAI constants are deprecated and frozen at the old names; 9.9 MB for ~30 strings |
| Reading `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT` | An implicit environment read; the convention requires that name only when an environment variable is used |
| A fake `Tracer` in tests | A double of an interface lugos does not own (packages/AGENTS.md) |

## Pending maintainer decisions

- ~~**D1 to D4** (section 9). Nothing in M6 that needs them starts before his yes.~~ Answered yes on 2026-12-02.
- Not a question, reported in the milestone report: the roadmap amendment of section 8 and assumptions 2 and 3.

## Consequences

- **Public API** (snapshots, READMEs and changesets in the same change):
  - `@lugos/core`: `toolElicitation`, `isToolElicitation`, `ToolElicitation`; `ApprovalRequest.carry`; `ToolContext.carry`; `run.started.model` (additive); `defineAgent` refuses duplicate tool names (**breaking** for an agent that had any);
  - `@lugos/hitl`: `parseElicitation`;
  - `@lugos/mcp` (new): `connectMcp`, `McpOptions`, `McpConnection`, `McpToolInfo`;
  - `@lugos/otel` (new): `tracedAgent`, `TraceOptions`, `GEN_AI_SEMCONV`.
- **Documentation:** the MCP README says that annotations are untrusted by default and what trust changes, that tool names need a prefix per server, that tools are listed once and a resume reconnects, that a denied elicitation is not sent to the server, that tool definitions and results of an untrusted server are untrusted content (`include` and wrapping are the caller's filters) and `structuredContent` is not validated, that stores of run state hold MCP `requestState` and are sensitive, which server asks an elicitation, the SDK's console output, and that stdio and OAuth are out of scope. The OTel README states the pinned conventions and their *Development* status, the partial content option, pull-time timing, the api and SDK versions for structured content, and that nothing is traced without `tracedAgent`.
- **Deferred:** client-side validation of `structuredContent` against `outputSchema` (section 1); stdio transport; OAuth; URL-mode elicitation; sampling and roots; `tools/list_changed`; MCP resources and prompts; metrics; MCP span attributes and trace propagation; forwarding `decline` and `cancel`.
- **Risks:**
  - The SDK moves fast (2.0 to 2.4 in three months); the exact pin and the wrapped types contain upgrades, and the ported scenarios catch regressions.
  - zod becomes a runtime dependency of `@lugos/mcp` users.
  - The GenAI conventions are *Development*: a later tag may rename attributes; the pin and the constant say which version lugos follows.
  - A long pause before an answer may meet an expired `requestState`: a `tool_failed` value, documented.

## Revision of 2026-12-02

The independent review returned "revise" (2 blocking, 11 important, 15 minor findings; it found the returned-ask design sound against `transition.ts` and no `carry` leak in the AG-UI and Elysia mappers). Every finding is applied:

- **B1**, a remote tool shadowing a local one: `defineAgent` refuses duplicate tool names (sections 2 and 7).
- **B2**, the SDK path: verified offline the same day; `request()` skips the `x-mcp-header` mirroring and `callTool` throws on an `InputRequiredResult` of a tool with an `outputSchema`, so `tools/call` goes through `callTool` with a `toolDefinition` without `outputSchema`, and client-side output validation is deferred (Context, section 1).
- **I1** `run.started.model` optional in the type; **I2** what a retry after a crash knows, and the kill point after the ask; **I3** a `tool.result` without an open span; **I4** the wrapper's own iteration; **I5** the attributes set and omitted, and the conversation id on a resume; **I6** red tests committed as `.pending` (specification); **I7** `fetch` required and no `signal`; **I8** tool definitions as untrusted content; **I9** `include`; **I10** hand-written test servers; **I11** a durable end-to-end criterion (specification).
- **M1** the core breakdown, cap 70 and tripwire 55; **M2** the resume rule for every approved elicitation; **M3** rounds; **M4** the key not sent; **M5** `carry` at rest; **M6** no `system_instructions`, no messages in statuses; **M7** `time_to_first_chunk`; **M8** spans counted at start; **M9** a `usage` before any step; **M10** to **M14** wording, versions, the clock, `parseElicitation` and the asking server; **M15** nothing to change.

The delta review approved with changes C1 to C11, all applied: a hand-written server for the mismatching `structuredContent` (C1); the side effects of `toolDefinition` (C2); T4 blocked by T2 (C3); how the wrapper aborts (C4); a criterion for `parent` (C5); otel's test edges and explicit corpora (C6); the core estimate stated once (C7); the stamp's effect on a static elicitation (C8); the earlier tests T2 updates (C9); the break point of FR-OT5 (C10); decisions, context, glossary and the place of test-only packages (C11).

## Amendment of 2026-12-02: the conformance fixture

Porting the scenarios in T3 (`packages/mcp/test/conformance/scenarios.ts`, from `@modelcontextprotocol/conformance` 0.2.0-alpha.12) corrected two facts of this ADR, without changing a decision:

- `requirements/2026-07-28.yaml` lists **25** required `auth/*` client scenarios (lines 80-104), not 26; six more appear only as not scored. *Context* and section 8 are corrected in place.
- The harness's `wire-schema-valid` check, run on every client scenario, validates each message against the specification's `schema.json`. lugos vendors neither that schema nor a JSON Schema validator, so the port checks each message with the server SDK's own type guards instead: a weaker check, marked as such in the fixture. The `request-metadata` scenario's first rejection (`-32022`) comes from a hand-written wire fixture (section 6), because the SDK server never rejects a version it supports. The standard-header checks of requests lugos never sends (the legacy `initialize`, resources and prompts) are skipped, as the harness itself reports them.

## Amendment of 2026-12-02: implementation notes from T4 and T7

- **The SDK is loaded when `connectMcp` is called** (`await import('@modelcontextprotocol/client')`, main entry), not when `@lugos/mcp` is imported: importing the SDK runs zod 4.6.7, which adds `__zod_globalConfig` and `__zod_globalRegistry` to `globalThis`, and a package import must have no side effect (packages/AGENTS.md, FR-MCP9). The two keys appear at the first connection; the MCP README says so.
- **Run totals include estimated usage.** Chat spans omit estimated token counts (section 5), but the agent span's totals add every `usage`, estimated or not, so a recovered run's charged worst case shows; the totals are also set when a run ends with `run.error`.
- **The conventions fixture lists more omitted attributes** than section 5: the inference span's conditionally required `gen_ai.prompt.name`, `gen_ai.prompt.version`, `gen_ai.request.top_k` and `server.port`, each with its reason (not in lugos's events).
- **FR-OT6 tests the pure fold in `test/unit/`**: the fold is not public, and an acceptance test may not import its package's `domain` (`check-deps`); `check-criteria` reads every test folder.

## Amendment of 2026-12-02: two criteria amended during T5

- ~~**FR-MCP6, the retry's id across a new connection.** JSON-RPC ids are scoped to a connection, and the client SDK 2.4.0 numbers each `Client`'s requests from 0 with no public way to set them, so a retry sent on a new connection may carry the same id as the first `tools/call`. The criterion now asks that the retry be a separate `tools/call` on the new connection; the new-id rule within one connection is FR-CF3's check. `requestState`, not the id, binds the retry to the first request.~~ Withdrawn: see the amendment after the judge below.
- **FR-CF3, a result without `resultType`.** The 2026-07-28 schema requires `resultType` of servers on that version and keeps absent-means-complete for servers on earlier ones; the SDK refuses such a result from a server that negotiated 2026-07-28. The scenario's check only reads that the client does not retry it, which holds; the criterion now says so, and that the call ends `tool_failed`.

## Amendment of 2026-12-02: after the M6 judge

- **The retry's JSON-RPC id differs across connections.** The T5 amendment of FR-MCP6 read MCP's rule as scoped to a connection; the rule is not ("The JSON-RPC `id` MUST be different between the initial request and the retry, as they are independent requests"), and 2026-07-28 over HTTP has no session to scope it. Since the SDK numbers each client's requests from 0, a retry after a restart repeated the first request's id, and a server that checks the rule, as the conformance scenario's own mock does, would refuse it. `connectMcp` now wraps the SDK's transport (`runtime/distinct-ids.ts`): each connection prefixes its request ids, and the ids of its cancellation notifications, with `lugos-<id>:` followed by the SDK's id as JSON, where the id comes from a new option `ids` (an `IdGen`, default the core's `randomIds`, now exported: runtime code reads no ambient randomness), and restores the SDK's id on each response. The SDK is not patched; its transport interface is public. FR-MCP6 is back to its approved wording.
- **A JSON value is a plain object.** The core's `isJsonObject` now requires a plain prototype, so a `Date` or a class instance is not JSON; a returned ask whose form or `carry` is not JSON ends the call `tool_failed` (a thrown tool) instead of storing a value that JSON would change.

## Amendment of 2026-12-12: a form returned by a call that may have run

Section 4 says that a denied ask ends the call `denied`. That no longer holds when the call runs again after an unknown outcome: the request of the ask it returns carries `outcomeUnknown` too, and its denial gives `tool_outcome_unknown` ([ADR 0008](0008-durable-runs.md#amendment-of-2026-12-12-what-the-question-about-a-retried-call-keeps), `lugos-8d1`). The request also shows the input the call ran with, edited or not, and the next attempt runs with it (`lugos-hkn`). What a retry after a crash knows is unchanged: neither `answer` nor `carry`.

## Amendment of 2026-12-12: a returned form refused by `authorize` (M24 T4)

Section 4 says that `resume()` does not tell a returned ask from a static elicitation, and need not. With `authorize` ([ADR 0030](0030-persistent-stores.md), section 13), it must: refused, the first had begun and reads `tool_outcome_unknown`, the second had not and reads `denied`. The request of a returned form says so: by its `carry`, which only a running tool gives, or by a new optional field, `began: true`, when it has none and the tool is not `read`. The reason stays `<tool> needs an answer`. A form whose call fails the validation of its input after the answer gives `tool_outcome_unknown` too. A human's denial is unchanged, and so is what a retry after a crash knows.

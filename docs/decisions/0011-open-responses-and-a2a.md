# ADR 0011 — More standards: an Open Responses model and an A2A client (M7)

- **Status:** Accepted (agent, under the delegation, 2026-12-02, 10:17), after an independent review ("revise", all findings applied) and its delta review ("approve with changes", C1 to C4 applied); D1 and Q1 were approved by the maintainer at 10:27. It names one dependency (D1, section 13) that no approved specification or ADR names, so the parts that need it wait for the maintainer's yes; it asks one question (Q1, a live session) that is not an exit criterion.
- **Decider:** the agent, under the delegation of 2026-11-29 (19:33), for every choice but the dependency and the live session; the maintainer for D1 and Q1 (AGENTS.md, "Ask before acting").
- **Sources:**
  - [roadmap row M7](../context/plan.md#milestones-and-exit-criteria) and the [M7 specification](../context/plan.md#m7--specification);
  - [decisions](../context/decisions.md) 11:05 of 2026-11-30 (re-baselined roadmap, standards of the Agentic AI Foundation) and the M7 research of 2026-12-02;
  - [ADR 0002](0002-core-runtime-and-provider-contract.md) (`ModelPort`, the provider's own adapter, section 8), [ADR 0003](0003-code-and-test-architecture.md) (layers, test doubles only for lugos ports), [ADR 0005](0005-provider-authentication.md) (credentials read at each request), [ADR 0006](0006-protocols-and-elysia.md) (flat protocol packages), [ADR 0008](0008-durable-runs.md) (journal, attempt rule, unknown outcomes; section 7, the A2A task states of a lugos run), [ADR 0009](0009-core-size-target.md) (at most 250 core lines for M6 to M8), [ADR 0010](0010-mcp-client-and-otel.md) (the returned ask and its `carry`, section 4; the connection shape, section 2; ported conformance, section 8);
  - the M7 research of 2026-12-02 by three independent workers (Open Responses, A2A, lugos seams), kept in private notes, with these primary sources:
    - Open Responses, repository `openresponses/openresponses` at `dce9ddb` (2026-10-29): `src/specifications/2026-04-24.mdx` (published at <https://www.openresponses.org/specification/2026-04-24>) lines 59-91, 221-338, 342-356, 430-518, 631-663, 717-758; `public/openapi/2026-04-24/openapi.json` (<https://www.openresponses.org/openapi/2026-04-24/openapi.json>, Apache-2.0); `schema/responses.tsp` lines 73, 189, 228; `schema/tools.tsp` line 96; `src/lib/sse-parser.ts` and `src/lib/compliance-tests.ts` (the server-side compliance suite); `CHARTER.md` lines 95-101;
    - Scaleway Generative APIs, OpenAPI `https://www.scaleway.com/en/developers/api/generative-apis/v1/schema.yml` lines 55-110 and 1323-1500, read on 2026-12-02;
    - A2A specification, `a2aproject/A2A` tag `v1.0.1` (`3303592`, 2026-05-28): `docs/specification.md` §3.1-3.7 (lines 446-764), §5.2-5.5, §7.3, §7.6, §8.2-8.4, §9; `specification/a2a.proto` lines 143-294, 336-359, 435-454, 648-659, 779-788; tag `v1.1.0-rc` (`78e1d6a`, 2026-10-29) for what 1.1 adds;
    - npm `@a2a-js/sdk` 1.3.0 (2026-09-29, Apache-2.0, SLSA provenance) and `jose` 6.2.19 (MIT), read from their tarballs: `dist/client/index.js`, `dist/server/index.js`, `dist/server/express/index.js` lines 3404-3500, `dist/index.d.ts`;
    - an offline smoke run of `@a2a-js/sdk` 1.3.0 on 2026-12-02 (Bun 1.4.5 and Node 22 in the pinned images, `--network=none` after the install, a global `fetch` that throws), kept in private notes;
    - A2A TCK, `a2aproject/a2a-tck` `main` at `5e6f37c2d3` (2026-11-18): `tck/requirements/versioning.py` lines 25-37 and 77-90, `tck/requirements/agent_card.py` lines 79-92, `scenarios/core_operations.feature`;
    - ACTS, the draft A2A conformance test suite, mirrored in `a2aproject/a2a-itk` `main` at `604239c697` (2026-11-19) from the open pull requests #1882 and #2227 of `a2aproject/A2A`: `scenarios/acts/client-parsing.acts.yaml` lines 15-327 and `scenarios/acts/multi-turn.acts.yaml` lines 11-70.

## Context

The roadmap asks M7 for an Open Responses provider adapter and an A2A client, each dependency with the maintainer's yes. Its exit criteria: the Open Responses adapter passes the provider contract suite on cassettes; the A2A client completes a task against an in-process server built with the official SDK, and `INPUT_REQUIRED` becomes an interrupt.

The research found, at `449c69c`:

- **Open Responses is one HTTP operation.** An OpenAPI 3.1 description of `POST /responses`, with prose rules, governed as an LF Projects series inside the Agentic AI Foundation; code and schema are Apache-2.0. Versions are dated and immutable: `2026-01-15` and `2026-04-24` (the current one). There is no official client package and no list of conformant servers. Its compliance suite tests **servers** only: there is no client scenario to port.
- **It can be used statelessly.** `previous_response_id` and `store` are optional; `input` takes every item a transcript needs: `message` (roles `user`, `system`, `developer`, `assistant`), `function_call` (`call_id`, `name`, `arguments`), `function_call_output` (`call_id`, `output`), `reasoning`. The specification gives `store` no default and its example shows `store: true`; one stateless server rejects `store: true`, Scaleway forces it to false. Item ids refer to stored items.
- **The request** has no required field. `max_output_tokens` is an integer **of at least 16** (`responses.tsp:73`). There is no `seed`. Function tools are the only standard tool type (`{ type: 'function', name, description, parameters, strict }`), and the response side documents `strict` as "Default `true`" (`tools.tsp:96`). `tool_choice` is `none`, `auto`, `required` or `{ type: 'function', name }`; JSON output is `text.format: { type: 'json_schema', name, schema }`. `instructions` holds a system prompt outside `input`.
- **The stream** is server-sent events whose JSON `data` repeats the event `type`. It MUST end with a terminal event, `response.completed`, `response.failed` or `response.incomplete`; `[DONE]` is optional; clients MUST ignore unknown slug-prefixed events. 24 standard event types exist. Text arrives as `response.output_text.delta`; a function call's `call_id` and `name` come only with `response.output_item.added` and `.done`, its arguments as `response.function_call_arguments.delta` keyed by `item_id`. `response.incomplete` carries `incomplete_details.reason`, a free string whose values in practice are `max_output_tokens` and `content_filter`. Usage (`input_tokens`, `output_tokens`, cached and reasoning token counts) is on the terminal response. An error in the stream is an `error` event, then `response.failed`. The HTTP error envelope is the chat-completions one, which `mapping/errors.ts` already parses.
- **Servers follow a dialect more than the letter.** Scaleway serves `POST /v1/responses` on the base URL and key of its chat completions; it **does not support `instructions`**, `previous_response_id` or `include`, forces `store` to false, and documents only `message` input items, with a note that tool results "can be sent using `role:user`". Whether it accepts `function_call` and `function_call_output` items is **unverified**: only a live session can say.
- **The provider package already holds everything but the mapping.** About 250 of its 690 non-test lines are protocol-neutral: `post` and its retries, credentials, `ProviderError` and the envelope parser, the retry delay, the SSE reader (`eventsource-parser`), the factory checks. A second package would duplicate them or make them public API.
- **A2A 1.0.1 is the current release** (Linux Foundation, Apache-2.0); 1.1 is a release candidate that adds fields and keeps the task states. A client must send `A2A-Version` (major and minor only) on every request, pick the first interface of the Agent Card's `supportedInterfaces` it supports and send that interface's `tenant` on every request. Discovery reads `/.well-known/agent-card.json`; **the card's interfaces may point to any URL**, another host included.
- **A blocking `SendMessage` is the default**: the server MUST wait for a terminal state (`COMPLETED`, `FAILED`, `CANCELED`, `REJECTED`) or an interrupted one (`INPUT_REQUIRED`, `AUTH_REQUIRED`), and answers with a `Task` or a direct `Message`. `INPUT_REQUIRED` is continued by a new message with the same `taskId` and `contextId`; the question is the task's `status.message` (parts, no structured form in 1.0.1). `AUTH_REQUIRED` expects credentials out of band. `messageId` is required and chosen by the sender, and "agents may utilize the `messageId` to detect duplicate messages" (§3.3.1, a MAY). Skills have no input schema and no request field selects one.
- **`@a2a-js/sdk` 1.3.0** is the official TypeScript SDK: Apache-2.0, one runtime dependency (`jose` ^6, MIT, no dependency); its optional peers (an HTTP framework, gRPC, databases) are needed only by subpaths lugos does not import. Every transport and the card resolver **fall back to the global `fetch`** when none is injected, and the client writes `console.error` when it cannot parse an SSE event. It has ProtoJSON codecs (`toJSON`/`fromJSON`). Its types are generated code (numeric enums, `$case` unions, Node's `Buffer` for raw bytes).
- **The offline smoke run confirmed and added** (Bun and Node alike):
  - the install is exactly `@a2a-js/sdk` 1.3.0 and `jose` 6.2.19, and installs a `bin`, `a2a-db`, into `node_modules/.bin` (nothing runs it); 4.5 MB installed, `jose` 222 KB; a bundle of what a wrapper uses is 134 KB minified, 26 KB gzipped;
  - importing `./client`, the root entry or `./server` adds no `globalThis` key, starts no timer, calls no `fetch` and prints nothing;
  - with the resolver and the JSON-RPC transport built with an injected `fetch`, no path uses the global `fetch`; `A2A-Version: 1.0` is on the card request and on every RPC, overriding a caller's value; the interface's `tenant` fills `params.tenant` on every RPC; `serviceParameters` reach RPCs as headers but **never the card request**; the request's `signal` reaches `fetch`, but an already aborted signal is not checked before the request;
  - **the client follows a card's interface to another origin without any check**;
  - the client never generates a `messageId`: a message without one is refused by the server (`RequestMalformedError`); a caller's `messageId` is sent verbatim;
  - a blocking `SendMessage` returns at `INPUT_REQUIRED`, and a **new** client continues the task with its `taskId` and `contextId` until it completes;
  - a task in `FAILED` and an executor that throws both come back as a `Task` in `TASK_STATE_FAILED`, not as an error;
  - JSON-RPC errors are thrown as subclasses of `A2AError` (`@a2a-js/sdk/errors`), told apart by `name` (they expose no numeric `code`): an unknown task, a mismatched `contextId` (`RequestMalformedError`), a message to a task already terminal (`UnsupportedOperationError`); an HTTP error with a non-JSON body and a non-2xx card request are plain `Error`s; a network failure and an abort are the `fetch` rejection itself, unwrapped;
  - the SDK's `.d.ts` references Node's `Buffer`: it compiles without Node's types only with `skipLibCheck` (lugos's setting).
- **The SDK has server classes but no Web handler.** `DefaultRequestHandler`, `InMemoryTaskStore` and the framework-neutral `JsonRpcTransportHandler` exist; the only HTTP glue is for one Node framework (about 100 lines). The smoke run's in-process `Request => Response` adapter, which copies that glue's steps, is **57 lines**, and needs `UnauthenticatedUser` and `Extensions` besides the handler pieces.
- **No released client conformance suite exists.** The TCK tests servers; three of its requirements concern clients (VER-CLIENT-001, VER-CLIENT-002, CARD-CLIENT-001, the last "not automatable" there). ACTS is a draft (open pull requests) with eight client tests, six of them parse tests (CLIENT-PARSE-001 to -006), run upstream by giving a real SDK client a `fetch` that returns a golden payload.
- **The M6 returned ask fits `INPUT_REQUIRED`** with no core change: `execute` returns `toolElicitation(elicitation, carry)`, and the approved resume runs the same tool call again with `ctx.answer` and `ctx.carry` (ADR 0010, section 4). The approval desk accepts only a flat form (`@lugos/hitl`'s form check), so a free-text question must be a form of one string field.
- **Sizes** (non-test lines, 2026-12-02, at `449c69c`): core 2,063 of 2,300, with 204 of ADR 0009's 250 lines left for M7 and M8; `provider-openai-compatible` 690 of 800; `testing` 1,317 of 1,320; `hitl` 878 of 900; `mcp` 370 of 400.

## Decisions

### 1. Open Responses is a second model of `@lugos/provider-openai-compatible`

- **`provider.responses(modelId, credentials?)`** returns a `ModelPort` that speaks Open Responses **2026-04-24** to `POST {baseURL}/responses`. It is named after its endpoint, as `chat` is after `/chat/completions`, takes the same optional per-model credentials, and has the id `<name>:<modelId>`, like the provider's other models: the id names the model, not the wire format.
- It **shares** the provider's configuration (`baseURL` required, no default endpoint or model), credentials (`apiKey` and `headers`, resolved at every attempt, ADR 0005), `fetch`, retries (`maxRetries`, `sleep`, `random`), `ProviderError` and its envelope parser, and the SSE reader. `maxTokensField` does not apply: the field is always `max_output_tokens`.
- **No new package, no new graph edge, no new dependency.** The package's name says "OpenAI-compatible" while it now also serves a Foundation standard; the README says it serves two wire formats. Renaming is a product decision left for the M8 placement review.
- **Hand-written** on `fetch` and `eventsource-parser`, for the reasons of ADR 0002, section 8: the surface lugos needs is one POST, about eight event types and five input item types; the existing transport does the rest. No client package exists for the standard, and the alternatives (an adapter written for another framework's provider interface, a vendor SDK) bring large trees and defaults that break "no default endpoint" or omit `store`, and would still need a `ModelPort` mapping of the same size.
- **Layers.** Wire names stay in `src/mapping` (`responses-request.ts`, and `responses-stream.ts`, a pure fold over events like `stream.ts`); `src/transport/responses.ts` posts and reads, with the SSE reader moved from `chat.ts` to a shared `transport/sse.ts`.

### 2. The request: stateless, the whole history every step

| `ModelRequest` | Open Responses body |
|---|---|
| (always) | `model`, `stream: true`, `store: false`. Never `previous_response_id`, `conversation`, `include`, `background`, `instructions`, `stream_options`, `parallel_tool_calls` or an item `id` |
| `SystemMessage` | an input item `{ type: 'message', role: 'system', content }`, at its position in `input` |
| `UserMessage` | `{ type: 'message', role: 'user', content: [{ type: 'input_text', text }] }`, one part per text part |
| `AssistantMessage` text | `{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text, … }] }` with the fields the pinned schema requires; omitted when the message has no text |
| `AssistantMessage` tool-call part | one `{ type: 'function_call', call_id, name, arguments }` item per tool-call part, after the message, `arguments` exactly the part's `input` |
| `ToolMessage` result | one `{ type: 'function_call_output', call_id, output }` item per result, with the tool call's `call_id`; `output` is a string output as is, any other output as its JSON text (as the chat model does; the result's `kind` is not on the wire) |
| `tools` | `{ type: 'function', name, description, parameters, strict: false }`; `tools` and `tool_choice` omitted when there is no tool |
| `toolChoice` | `'auto'`, `'none'`, `'required'` as is; `{ type: 'tool', name }` → `{ type: 'function', name }` |
| `responseFormat` json | `text: { format: { type: 'json_schema', name: 'output', schema } }` |
| `maxOutputTokens` | `max_output_tokens`, **sent as is**, below 16 included |
| `temperature` | `temperature` |
| `seed` | not sent (the standard has no field) |

- **Stateless only.** lugos holds the history (the run's messages, and the conversation store of ADR 0007), so every request carries it whole, with `store: false` explicit because the standard gives no default. Item ids are omitted, so a server never tries to resolve stored items. Server-side state would make a server hold untrusted content and the transcript outside the caller's stores.
- **System instructions go as a `system` input item, not `instructions`.** Scaleway rejects `instructions`, an item keeps the message's position, and `system` is lugos's own role (the standard also accepts `developer`, with no stated difference for a stateless client). Only a `SystemMessage` reaches that item: user input, tool results and retrieved content stay in `user` items and `function_call_output` items (AGENTS.md, Security).
- **`strict: false` explicitly** on every function tool: the request side leaves the default unstated, the response side documents `true`, and strict mode refuses schemas with optional properties. The tool's `inputSchema` is sent unchanged.
- **`max_output_tokens` below 16 is sent as is.** The core lowers `maxOutputTokens` to the remaining budget, so a step near the end of a budget can ask for fewer than 16. Clamping to 16 would break the budget mechanism, and refusing locally would be a policy; a server that validates the bound answers 400, which comes back as the usual `error` part (a `ProviderError`, not retried). A mechanism, not a policy. Consequence: on such a server, a run near the end of its budget ends with `run.error` (the provider's error), not with the `budget` stop reason; the README says so.

### 3. The stream: read what the mapping needs, ignore the rest

| `ModelStreamPart` | From |
|---|---|
| `text-delta` | each `response.output_text.delta`, as it arrives |
| `tool-call` | each `function_call` item, from its `response.output_item.done` (`call_id`, `name`, `arguments`); when a function call item has no `.done` before the terminal event, from its `response.output_item.added` and its `response.function_call_arguments.delta` events, concatenated by `item_id`. Emitted after the stream's last event, in `output_index` order, before `finish`; `arguments` unmodified. A `function_call` item of the terminal response's `output` whose `call_id` no streamed item carried is emitted from that output too, in its order, after the streamed ones |
| `finish { unified: 'stop', raw: 'completed' }` | `response.completed` when no `tool-call` part was emitted |
| `finish { unified: 'tool-calls', raw: 'completed' }` | `response.completed` when at least one `tool-call` part was emitted (no status says so: derived from the parts actually emitted, not from the terminal response's `output`) |
| `finish { unified: 'length' \| 'content-filter' \| 'other', raw: reason }` | `response.incomplete` whose `incomplete_details.reason` is `max_output_tokens`, `content_filter` or anything else |
| `finish { unified: 'interrupted' }` | the body ends without a terminal event, `[DONE]` or not |
| `finish.usage` | the terminal response's `usage.input_tokens` and `output_tokens`; absent or `null` when it has none (the core then charges its worst case) |
| `error` | the first of an `error` event (`error.code`, `error.message`) or `response.failed` (`response.error`): a `ProviderError` with `status` the HTTP status (200 inside a stream), `providerCode` the code, or the error's `type` when the code is `null` (as `errorFromEnvelope` does), not retryable; nothing follows it. A `data` field that is not JSON is an `error` part too, as in the chat model. A non-2xx answer before the stream gives the `error` part with `requestSent`, after the shared retries |

- **Tolerance.** Every other event is ignored: `response.created`, `queued`, `in_progress`, `content_part.*`, `output_text.done`, `output_text.annotation.added`, `function_call_arguments.done`, every `reasoning*` and `refusal*` event, slug-prefixed events and unknown types, and `[DONE]`. Output items other than `message` and `function_call` are ignored. Only the terminal event is required.
- **Abort** follows `ModelPort`: an aborted signal makes iteration reject with `signal.reason` and no part follows; the model checks the signal before posting, as the chat model does.

### 4. What the model drops

Each is a non-goal of M7, stated in the README:

- **Reasoning items** (output items, summaries, encrypted content): not read and never sent back, since `Message` has no part for them and adding one is a core change (21 to 42 lines). A reasoning model therefore starts each step without its earlier reasoning; it still receives every message, tool call and tool result.
- **Refusals:** a refusal content part and its events are dropped. A reply that holds only a refusal finishes with its terminal event's reason (`stop` after `response.completed`) and no text, so the run records an empty assistant reply and the model sees no refusal text in later steps.
- **Annotations** (citations), log probabilities and the assistant `phase`: dropped; later steps send assistant text without them.
- **`seed`:** not sent, since the standard has no field; a request's `seed` has no effect on this model.
- **Cached and reasoning token counts:** not reported (`ReportedUsage` holds input and output tokens only).
- ~~Multimodal input,~~ hosted tools (they would make the provider act on the network for lugos), `parallel_tool_calls`, `reasoning` options, `previous_response_id`, `/responses/compact` and the WebSocket mode. *(Multimodal input superseded by [ADR 0025](0025-multimodal-message-parts.md) on 2026-12-10: a URL part is a value the caller wrote into the input, which the provider fetches as it would any field of the request, while a hosted tool lets the model decide what the provider fetches, at any step; ADR 0025 §2)*

### 5. Cassettes checked against the pinned schema; a live session is a question

- **The contract suite runs on hand-written cassettes** in the Open Responses wire format, as the chat model's contract cassettes are (provider AGENTS.md: "generated fixtures in the provider's wire format"), written from the specification's examples for `modelPortContract`'s two scenarios, plus the adapter's own cassettes for what the contract does not check. `@lugos/testing` and its scenarios are unchanged.
- **A pinned excerpt of the 2026-04-24 OpenAPI file is vendored as a test fixture** (`test/fixtures/open-responses-2026-04-24/`): the transitive closure, through `$ref`, of its roots: the request body (`CreateResponseBody`) and the 24 streaming events, which reach the input items, tools, the response resource, output items, content parts and errors; with the source URL, the commit `dce9ddb`, the excerpt rule and the Apache-2.0 licence text beside it. It is not shipped (outside the package's `files`). A test checks every request body and every SSE event of every Open Responses cassette against it, reading only `type`, `required`, `properties`, `items`, `enum`, `const`, `$ref`, `allOf`, `oneOf` and `anyOf` (the pinned file reaches an event's `response`, `item` and `error`, and the body's `text` and `tool_choice`, through `allOf: [{ $ref }, { description }]`); the other keywords are listed in the test as not checked. Only the body's top level is checked for undeclared fields: nested schemas may be open (a tool's `parameters` is `EmptyModelParam`, any object). It needs no validator dependency (a full JSON Schema validator would). This makes "on cassettes" mean "consistent with the pinned standard", not only with lugos's own reading of it; it does not show interoperability with a real server.
- **Fixture ids are short** (`resp_1`, `msg_1`, `fc_1`, `call_1`): the cassette secret scan (FR-K5) reads UUIDs, runs of 32 or more hexadecimal digits and runs of 40 or more letters and digits as secrets.
- **The live check is not an exit criterion** (Q1): one session against Scaleway's `/v1/responses`, with the maintainer's key at the hidden prompt, would show whether it accepts `function_call` and `function_call_output` items, a `system` input item, `max_output_tokens` below 16 and a named `tool_choice`. If he says yes, a `live responses` case is added to `scripts/ci-local.sh` (a gate change, decided here, made by the task that adds the session) and records under `test/cassettes/live-m7/`. Its observations are data, not assertions. Whatever it finds, the model keeps the standard's mapping: if Scaleway refuses `function_call_output`, the README says that its tool loops need the chat model; lugos does not send tool results as `user` messages to fit one server.

### 6. `@lugos/a2a` uses the official SDK, wrapped

- **A new flat package `@lugos/a2a`** (ADR 0006), depending on `@lugos/core` only and on `@a2a-js/sdk` **1.3.0, pinned exactly** (D1). Its source imports only the SDK's `./client` entry, its root entry (for the ProtoJSON codecs) and `./errors` (`A2AError`), never `./server`, `./server/express`, the gRPC subpaths or the database stores, and no `node:*`. The package's tests use the SDK's `./server` entry for the in-process server (section 11): the same dependency, used in tests.
- **No SDK type reaches the public API.** `api/a2a.d.ts` names lugos types only: an SDK type there would also break consumers that check library types without Node's types (`Buffer`, Context). Replies are converted to the specification's JSON with the SDK's `toJSON` codecs before lugos reads them, so the generated shapes (numeric enums, `$case`, `Buffer`) stay inside the runtime layer.
- **The caller's `fetch` is the only way out.** lugos builds the client factory itself, `new ClientFactory({ transports: [new JsonRpcTransportFactory({ fetchImpl })], cardResolver: new DefaultAgentCardResolver({ fetchImpl }) })`, where `fetchImpl` is the caller's `fetch` wrapped to add the `headers` callback's values to every request, and never uses the SDK's default factory options, whose transports fall back to the global `fetch`. The credentials go in that wrapping `fetch`, not in `serviceParameters`, because `serviceParameters` never reach the card request.
- **The SDK methods lugos uses** are few: the resolver reads the card; after lugos's checks (section 7), `factory.createFromAgentCard(card)` builds the client; each message is `client.sendMessage(SendMessageRequest.fromJSON({ message, … }), { signal })`, and the reply is read as JSON with `Task.toJSON` (a reply with a `status`) or `Message.toJSON`.
- **Reserved headers.** A `headers` callback value named `A2A-Version` or `Content-Type` (in any case) is refused: the SDK sets them, and a caller's value would contradict the version lugos speaks or the body it sends. Each read of the callback is checked; the card request reads it first, so `connectA2a` rejects with `LugosConfigError` naming the header, and a later read that returns one ends that tool call with `tool_failed`.
- **No redirect is followed.** The wrapping `fetch` sends every request, the card's included, with `redirect: 'error'`: a 307 or 308 to another host would carry the body and the credential headers past the origin rule (section 7). A redirect makes the request fail: `a2a_unavailable` at connection, `tool_failed` during a tool call.
- **Node and Bun only.** The SDK decodes raw parts with Node's `Buffer` (`fromJSON`), so `@lugos/a2a` runs on Node and Bun, lugos's targets, and not on a runtime without `Buffer`; the README says so.
- **JSON-RPC only**, A2A **1.0**. The HTTP+JSON binding is a later, additive transport factory; gRPC needs Node-only peers. The 0.3 compatibility layer is not enabled.
- **No side effect on import.** The smoke run found none in the entries lugos imports (Context), so `@lugos/a2a` imports the SDK statically; no dynamic import is needed, unlike `connectMcp` (ADR 0010, amendment from T4). A criterion checks that importing `@lugos/a2a` adds no `globalThis` key, starts no timer and calls no `fetch`, so an SDK upgrade that adds a side effect fails it.
- **The SDK's console output** (an unparsable SSE event; lugos never streams) is accepted and documented, as in M6.

### 7. The connection: one tool per remote agent

```ts
function connectA2a(options: A2aOptions): Promise<A2aConnection>

type A2aOptions = {
  readonly url: string | URL                 // required: the agent's base URL; card at <url>/.well-known/agent-card.json
  readonly fetch: Fetch                      // required: the caller's, the only way out
  readonly headers?: () => Readonly<Record<string, string>>  // read at each request, the card's included
  readonly name?: string                     // the tool's name; default the card's name
  readonly origins?: readonly string[]       // other origins the card's endpoint may be on; default none
  readonly effect?: Effect                   // default 'external'
  readonly needsApproval?: Tool['needsApproval']
  readonly maxRounds?: number                // default 10 (section 9)
}
type A2aConnection = {
  readonly tool: Tool                        // one tool for the remote agent
  readonly card: A2aCardInfo                 // what the card declares: name, description, version, endpoint, skills
}
```

- **Where the card is.** The SDK resolves the relative path `.well-known/agent-card.json` against the URL it is given, which drops the last path segment of a URL without a trailing slash. lugos gives it `url` with a trailing slash added when its path has none, so the card is read at `<url>/.well-known/agent-card.json` whatever the path: `http://agent.test` and `http://agent.test/` give `http://agent.test/.well-known/agent-card.json`, `https://host.test/agents/weather` gives `https://host.test/agents/weather/.well-known/agent-card.json`.
- **The card is read once**, at connection, through the caller's `fetch`, by lugos (the resolver), not by `createFromUrl`, because the SDK follows the card's endpoint wherever it points (Context). lugos selects the first interface whose `protocolBinding` is `JSONRPC` and whose `protocolVersion` has major and minor `1.0` (a patch number is ignored, as the specification requires), checks its origin, and gives `createFromAgentCard` a card holding only that interface, so the endpoint lugos checked is the one the SDK uses. A run never reads the card; a resume connects again, as with MCP. There is no `close()`: A2A over HTTP has no session.
- **The endpoint must be on the card's origin.** An interface whose URL has another origin than `url` (scheme, host and port) is refused unless the caller lists that origin in `origins`: `connectA2a` rejects with **`LugosConfigError`** naming the origin, before any request to it. A card is remote data, and without this rule a card could send every message, with the caller's credentials from `headers`, to a host the caller never named; the caller's `fetch` could filter hosts, but a safe default should not depend on it. `LugosConfigError` and not `a2a_unavailable`, because the agent is reachable and speaks A2A, and only the caller's configuration (listing the origin) changes the outcome, as for an MCP tool name the caller must drop (FR-MCP3).
- **`a2a_unavailable`.** `connectA2a` rejects with `LugosError` code `a2a_unavailable` when the card cannot be fetched (a rejected `fetch`, a non-2xx status: the resolver's plain `Error` or the `fetch` rejection), is not a valid Agent Card for lugos (not a JSON object; no non-empty string `name`; no `supportedInterfaces` array; a selected interface whose `url` is not an absolute URL; `description`, `version` and `skills` are read when present, and a skill without a non-empty `name` is skipped), or has no JSON-RPC interface at 1.0; and with `LugosConfigError` for invalid options (`url` not absolute, no `fetch`, an `origins` entry that is not an origin, `maxRounds` not a positive integer) or names.
- **Name.** The tool's name is `name` when given, else the card's `name`. It must match `^[a-zA-Z0-9_-]{1,64}$`, the rule of MCP tool names; otherwise `connectA2a` rejects with `LugosConfigError` naming it. lugos never rewrites a name (the model and the approval policies see it); a card name in free text ("Weather Agent") needs the `name` option. The core already refuses two tools with one name (ADR 0010, section 2).
- **One tool per remote agent, not per skill.** Skills have no input schema and no request field selects one, so they cannot be separate tools. The tool's `description` is the card's description followed by each skill's name and description. That text is untrusted (the third channel of ADR 0010, section 3): the README says so, and a caller replaces it by wrapping the tool (`{ ...connection.tool, description }`).
- **Input.** `inputSchema` is `{ type: 'object', properties: { message: { type: 'string', description: 'The message to send to the remote agent' } }, required: ['message'], additionalProperties: false }`. The tool has no `validate` (no validator dependency); `execute` checks that the input is an object with a string `message` and returns `toolError('input_invalid', …)` otherwise, sending nothing. The model cannot pick a `contextId`: letting it address any server context is deferred.
- **Effect and approval.** A2A declares no effect hints, so the tool is `external` and not idempotent, the strictest effect, which the examples gate behind approval; `effect` overrides it and `needsApproval` is the caller's, as in `@lugos/mcp`. There is no `idempotent` option: deduplication by `messageId` is only a MAY for servers (section 10), and a caller who knows better can wrap the tool.

### 8. A tool call is one blocking `SendMessage`

- **The request.** `execute` sends `SendMessage` with `message: { messageId: '<idempotencyKey>:<round>', role: 'ROLE_USER', parts: [{ text: input.message }] }`, round 0 for the first message, blocking (`returnImmediately` never true), with the run's `signal`. lugos always sets `messageId`: the SDK never generates one, and a server refuses a message without it. `execute` checks the signal before sending, since the SDK sends even with an aborted signal. The SDK adds `A2A-Version: 1.0` and the interface's `tenant`. Unlike MCP, A2A has a field that can carry the idempotency key (section 10).
- **The value.** A direct `Message` reply, or a task in `COMPLETED`, is the tool's value, a JSON object (untrusted content, in the `tool` part):

  ```ts
  {
    text: string                    // the text parts, in order, joined with '\n' ('' when none)
    data?: JsonValue[]              // the data parts' values, in order; absent when none
    files?: { filename?: string, mediaType?: string, url?: string, bytes?: number }[]
                                    // url parts by reference; raw parts by size only, never their bytes
    taskId?: string, contextId?: string   // for a task
  }
  ```

  The parts are the message's for a direct reply; for a task, those of its artifacts in order, or, when it has no artifact, those of its status message. Raw bytes would fill the model's context with base64 the model cannot use; a caller that needs them calls the agent itself.
- **Failures are `tool_failed` values**, with a message naming the state or the error's name and the agent's status text when there is one: a task in `FAILED` (which is also how the SDK's server reports an agent that threw), `REJECTED` or `CANCELED`; `AUTH_REQUIRED` (credentials come out of band, through the caller's `headers`, ADR 0005; asking a human would push credentials through run state); a task still `SUBMITTED` or `WORKING` (a non-conforming blocking reply, or a server's own timeout), with its `taskId` in the message; an A2A or JSON-RPC error (an `A2AError`, named by its `name`, since the SDK exposes no numeric code: an unknown task, a mismatched context, a message to a task already terminal), an HTTP error, a transport error (the `fetch` rejection). `execute` reads the run's own signal first: a rejection while it is aborted is the abort, not a failure.
- **No polling in M7.** A blocking `SendMessage` is specified to return only at a terminal or interrupted state, so a `WORKING` reply is the server's deviation or timeout. Polling inside `execute` needs a wait between attempts, and lugos runtime code has only `Clock.now()`, no timer: a caller-supplied wait is a new port, and interrupting on `WORKING` would put a human in front of a question that does not exist. Long tasks are bounded by the run's signal and the caller's `fetch`. Streaming, `GetTask`, `SubscribeToTask` and push notifications are not used.
- **Abort.** The run's signal aborts the request (the SDK passes it to `fetch` and rethrows its reason unwrapped), and the run ends `aborted`. **No `CancelTask` is sent**, even when the `taskId` is known (a resumed round): the signal is already aborted, so the request would need a fresh, unbounded signal and would be a network request the caller did not ask for after asking to stop; the specification does not guarantee its success either. The remote task may keep running; the README says so.

### 9. `INPUT_REQUIRED` is a returned ask

- A task in `INPUT_REQUIRED` makes `execute` return `toolElicitation({ message, requestedSchema }, carry)`:
  - `message`: the text parts of the task's status message, joined with `'\n'`; when it has none, `The remote agent <tool name> needs more input.` Non-text parts of the question are not shown. It is the remote agent's own text, shown to a human, never put in a system message;
  - `requestedSchema`: `{ type: 'object', properties: { reply: { type: 'string', title: 'Reply' } }, required: ['reply'] }`, the one flat form that holds free text, since A2A 1.0.1 defines no structured question;
  - `carry`: `{ taskId, contextId, round }`, where `round` is the next message's round (1 after the first ask). These are not secrets, but `carry` is server state and never reaches a client (ADR 0010, section 4).
- **The approved resume** runs the tool call again (the core's rule) with `ctx.answer` and `ctx.carry`. `execute` checks the answer against the form, then sends `SendMessage` with `message: { messageId: '<idempotencyKey>:<round>', taskId, contextId, role: 'ROLE_USER', parts: [{ text: answer.reply }] }`. The reply maps as in section 8; another `INPUT_REQUIRED` is another ask, with `round + 1`. A tool call asks at most `maxRounds` times (default 10, as MCP); the next `INPUT_REQUIRED` ends it with `tool_failed`.
- **The carry is checked too.** A resumed tool call whose `ctx.carry` is not `{ taskId: string, contextId: string, round: integer ≥ 1 }` ends with `tool_failed` and sends nothing: like the answer, it comes from a stored state that the desk may not have written.
- **The answer check is the package's own.** An answer that is not an object holding exactly a string `reply` ends the tool call with `toolError('input_invalid', …)` and sends nothing: defence in depth for a state written without the desk, as `@lugos/mcp` does. The form is fixed, so this is about five lines; an edge to `@lugos/hitl` for its generic form check would cost a dependency for nothing the fixed form needs. A test checks that the form passes `@lugos/hitl`'s `parseElicitation`, through a test edge.
- **A denied ask** ends the tool call `denied` and the model receives the denial, as in M6; the server is not told, and the remote task stays `INPUT_REQUIRED` until the server expires it (A2A allows it). An answer given late may meet a purged task: the server's error is a `tool_failed` value.

### 10. Durable runs: the round-0 `messageId` makes a retry recognisable

- An A2A tool is journaled like any `external` tool (ADR 0008). The returned ask uses M6's attempt rule unchanged: each approved round allows one attempt.
- **An approved unknown-outcome retry runs without `answer` and `carry`** (ADR 0010, section 4), so `execute` starts over: round 0, no `taskId`, and the same `messageId` `<idempotencyKey>:0` as the first message, because the key is stable across recovery. A server that deduplicates by `messageId` (§3.3.1 allows it) then does not create a second task; one that does not may. That is why the tool stays `external` and not idempotent, and why an unknown outcome still asks a human. After a crash during a later round, the retry also starts over at round 0, so the human may be asked the question again; documented, as for MCP.
- Re-attaching to a task after a crash (a checkpoint inside a running tool call, 35 to 56 core lines) or carrying `carry` into the retry (about 3) is deferred: no M7 criterion needs it.

### 11. Conformance: draft client tests and TCK client requirements, ported offline

- **There is no released client suite to run.** The specification's criteria port, as offline acceptance tests, the six ACTS client parse tests (CLIENT-PARSE-001 to -006, draft, `a2a-itk` at `604239c697`) and the three TCK client requirements (VER-CLIENT-001, VER-CLIENT-002, CARD-CLIENT-001, `a2a-tck` at `5e6f37c2d3`), listed with their sources and draft status in a vendored fixture, as M6's FR-CF1 did. ACTS CORE-MULTI-001 (`multi-turn.acts.yaml`, the three-turn flow, draft) is listed too. ACTS CLIENT-CAP-001 ("check capabilities before optional operations") holds because lugos calls no optional operation: the tests' `fetch` refuses any JSON-RPC method other than `SendMessage`, so every A2A test enforces it, and one criterion drives the complete, ask-and-resume, abort and failure flows and asserts the methods sent. CLIENT-AUTH-001 (the extended card) does not apply.
- **Adaptations of the golden payloads**, each named in the fixture: every payload's JSON-RPC id (a string such as `req-001` upstream) is replaced by the id the SDK sent; CLIENT-PARSE-003, -004 and -006 use the operation `get_task`, which lugos never sends, so they are served as replies to `SendMessage`, and the bare `Task` results of 003 and 006 are wrapped as `{ task }`, the `SendMessage` result shape. Nothing else in a payload changes.
- **The SDK server matches versions exactly.** `validateVersion` (`dist/server/index.js:3834-3853`) compares the requested `A2A-Version` with the card's `protocolVersion` strings as they are, so a card declaring `1.0.1` makes the SDK server refuse every RPC sent with `A2A-Version: 1.0` (`VersionNotSupportedError`), although the specification says a patch number must not affect negotiation. For VER-CLIENT-002, the test adapter serves a card whose interface declares `1.0.1` while the SDK handler is built on the same card declaring `1.0`: an adaptation recorded in the fixture, and a deviation of the SDK server, not of the client.
- **The in-process server** is built with the SDK's server classes (`DefaultRequestHandler`, `InMemoryTaskStore`, `JsonRpcTransportHandler`, `validateVersion`) behind a **test-only `Request => Response` adapter** in the package's test folder (57 lines in the smoke run, with `UnauthenticatedUser` and `Extensions`), which follows the SDK's own HTTP glue step by step (content type, call context, version check, JSON reply) and answers the card's well-known path; the `fetch` given to `connectA2a` calls it and records each raw `Request`, with no socket. Its executor chooses its behaviour from the message text, as the TCK's server does by `messageId` prefix. A behaviour the SDK refuses to produce comes from a `Request => Response` handler written in the test, named as a hand-written wire fixture (ADR 0010, section 6). Server-generated ids are compared with what the server recorded, never asserted by value.
- **The adapter is lugos's code, not the SDK's**: a deviation in it could hide a client defect. The golden payloads of ACTS, served by a hand-written wire fixture without the adapter and changed only as the fixture lists, are a check that does not go through lugos's server glue.
- **Roadmap amendment:** the A2A server is in-process through a test-only adapter, and the Open Responses cassettes are hand-written and checked against the pinned schema (the M7 specification gives the wording).

### 12. Packages, graph, sizes and the core

- **`dependency-graph.json`:** a new entry `@lugos/a2a` (`lugos`: `@lugos/core`; `external`: `@a2a-js/sdk`; `test`: `@lugos/testing` and `@lugos/hitl`; layers `domain`, `runtime`; `domain` pure). The provider's entry is unchanged.
- **Size targets** (`scripts/lib/size.ts`, non-test lines):
  - `provider-openai-compatible` **800 → 1,150**: measured 690; the Open Responses mapping, stream fold, transport and factory method are estimated at 270 to 380 lines (960 to 1,070); the target adds about 20 % of the upper estimate as margin, the margin M6 gave `mcp` and `otel`.
  - `a2a` **350** (estimate 250 to 300: card reading, interface and origin, names, the result and state mapping, rounds and the answer check in `domain`; the connection, the wrapped `fetch` and `execute` in `runtime`).
- **No core change.** M7 adds 0 core lines; 204 of ADR 0009's 250 remain for M8. A task that finds it needs a core line stops and reports. `@lugos/hitl` and `@lugos/testing` (1,317 of 1,320) are unchanged: M7 adds no testing helper, and the A2A test adapter lives in `packages/a2a/test/`.
- The new package is registered where every package is: the `typecheck` script, `tsconfig.build.json`, `vitest.config.ts` coverage, `size.ts` and its test, the graph, `examples/no-side-effects.test.ts`, the licence copies.

### 13. Dependency (the maintainer's yes)

| # | Package | Kind | Why |
|---|---|---|---|
| D1 | `@a2a-js/sdk` 1.3.0 (exact, Apache-2.0), with `jose` ^6.2.3 (6.2.19 today, MIT, no dependency); its optional peers are not installed | `dependencies` of `@lugos/a2a`; its `./server` entry is used by the package's tests | The roadmap's official SDK; sections 6 and 11 |

The smoke run installed exactly these two packages (4.5 MB and 222 KB). The SDK declares a `bin`, `a2a-db`, which the install links into `node_modules/.bin`; nothing in lugos runs it. Neither package is `@ai-sdk/gateway` or `@vercel/*`. If the maintainer refuses D1, the fallback is a hand-written JSON-RPC client of about 500 lines (envelope, card parsing and interface selection, version header, tenant, error codes, type guards), and the roadmap's "server built with the official SDK" would still need the SDK as a development dependency: a new ADR.

The vendored test fixtures are not dependencies; their licences are recorded: the Open Responses OpenAPI excerpt (Apache-2.0, with its licence text), the ACTS and TCK excerpts (Apache-2.0, quoted with their source and commit).

### 14. Assumptions

1. Dropping reasoning items conforms: the standard round-trips them only when the client kept them (section 4).
2. A system message as a `system` input item is honoured by servers like `instructions` would be (unverified on Scaleway; Q1).
3. `incomplete_details.reason` values other than `max_output_tokens` and `content_filter` map to `other`, since the standard names none.
4. A2A 1.0 servers keep answering 1.0 clients after 1.1 ships (the specification's versioning rules are unchanged in `v1.1.0-rc`).
5. An approved unknown-outcome retry starts the A2A tool call over at round 0 (section 10).

## Alternatives rejected

| Alternative | Why not |
|---|---|
| A new package for Open Responses, duplicating the transport | About 650 to 700 lines with 330 duplicated, two `ProviderError` classes, every retry or credential fix made twice |
| A new package importing the provider's transport through a subpath export | Makes `post`, `Transport` and `headersFor` public API of the provider, and couples two adapters through it |
| A shared HTTP package for providers | One more package to maintain for two adapters |
| A third-party Open Responses adapter, or a vendor SDK | Large trees; one folds system messages into `instructions`, which Scaleway rejects, and sets no `store`; the other defaults its endpoint from the environment and adds its own retries; both still need the `ModelPort` mapping |
| Server-side state (`previous_response_id`, `store: true`) | History must stay in the caller's stores; some servers refuse it; a stored transcript is a second copy of untrusted content |
| `instructions` for the system prompt | Rejected by Scaleway; loses the message's position |
| Clamping `max_output_tokens` to 16 | Breaks the budget mechanism; the server's own error is a value |
| Mapping a refusal to `content-filter` | No criterion needs it; a later, additive change |
| A JSON Schema validator for the fixtures | A dependency for tests; the targeted check of types and required fields covers what the cassettes use |
| A hand-written A2A client | About 500 lines that must follow every minor version, and the SDK is needed for the test server anyway |
| One tool per skill | No request field selects a skill; skills have no input schema |
| Following the card to any origin | A card could redirect messages and credentials to a host the caller never named |
| `a2a_unavailable` for a cross-origin endpoint | Only the caller's configuration changes the outcome: a configuration error, as for MCP names |
| Polling `WORKING` inside the tool call | Needs a wait port lugos does not have; blocking `SendMessage` already waits |
| Streaming `SendStreamingMessage` | Unclear behaviour at `INPUT_REQUIRED`; needs the streaming capability; blocking is the default |
| `CancelTask` on abort | A network request after the caller asked to stop, with a fresh signal, and not guaranteed to succeed |
| Asking a human on `AUTH_REQUIRED` | Credentials come out of band; in-band credentials would pass through run state and the model's context |
| The `@lugos/a2a → @lugos/hitl` edge for the answer check | A fixed one-field form needs five lines, not a generic form parser |
| A Node HTTP framework as a test dependency for the server | Needs a listening socket; a test adapter over the SDK's transport handler needs none |

## Pending maintainer decisions

- **D1** (section 13). Nothing in M7 that needs `@a2a-js/sdk` starts before his yes; the Open Responses work does not need it.
- **Q1** (section 5): one live session against Scaleway's `/v1/responses`, with his key, at a cost of a few cents. Not an exit criterion; default without it: cassettes only, Scaleway's support stated as unverified in the README.
- Not a question, reported in the milestone report: the roadmap amendment (section 11) and assumptions 1 to 5.

## Consequences

- **Public API** (snapshots, READMEs and changesets in the same change):
  - `@lugos/provider-openai-compatible`: `OpenAICompatibleProvider.responses` (additive);
  - `@lugos/a2a` (new): `connectA2a`, `A2aOptions`, `A2aConnection`, `A2aCardInfo`.
- **Documentation:** the provider README states the two wire formats, the pinned Open Responses version, the stateless body (`store: false`, the whole history, no item ids), the `system` input item, `strict: false`, `max_output_tokens` sent as is (so a run near its budget may end with `run.error` on a server that validates it), everything section 4 drops, and that Scaleway's tool loops over `/v1/responses` are unverified (or what Q1 found). The A2A README states the card read once (and where) and a resume that reconnects, the origin rule and `origins`, no redirect followed, the reserved headers, Node and Bun only (`Buffer`), the name rule, the untrusted card text and remote question (which agent asks: the tool name), the value's shape and the dropped bytes, the failures, no polling and no `CancelTask`, the denied ask left on the server, the round-0 `messageId` on a retry and when a server may create a second task, the SDK's console output, JSON-RPC and 1.0 only.
- **Deferred:** reasoning items; refusals as a finish reason; annotations; the HTTP+JSON and gRPC bindings; streaming, polling, `GetTask`, `SubscribeToTask` and push notifications; `CancelTask`; signed cards (verification needs keys the caller trusts: a later caller callback); extended cards; data and file parts from the model; a model-chosen `contextId`; `AUTH_REQUIRED` as a question; re-attaching a remote task after a crash.
- **Risks:**
  - Scaleway may refuse `function_call_output`: then the first consumer's tool loops over Open Responses need the chat model there (Q1 would tell).
  - Open Responses is young (two dated versions in ten months) and servers follow a dialect: the pin, the tolerant reader and the schema check contain it.
  - The SDK will move to A2A 1.1 soon (unreleased work upstream); the exact pin contains it and the ported tests catch regressions.
  - The test adapter is lugos's own glue: the golden payloads check the client without it.
  - ACTS is a draft: its tests may change before release; the fixture pins the commit.
  - Long blocking requests may meet proxy timeouts: a `tool_failed` value, documented.

## Amendment 2026-12-02: the outcome of Q1

The maintainer's live sessions (decisions, 13:38) answered Q1. Scaleway serves `/v1/responses` per model: the chat model `mistral-small-3.2-24b-instruct-2506` answers `422 route_not_supported`. With `gpt-oss-120b` it accepts the `system` input item, `function_call` and `function_call_output` items in a tool loop (the agent ended `end` on the tool's result), a named `tool_choice` (honoured), and `max_output_tokens: 8` (ending `length`, raw `max_output_tokens`). Assumption 2 holds on that server, and the risk in Consequences (a refused `function_call_output`) did not occur. The cassettes are under `packages/provider-openai-compatible/test/cassettes/live-m7/` and replayed offline.

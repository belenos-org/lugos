# ADR 0012 — An open model boundary: wire formats, provider data and caller identity (M8)

- **Status:** Proposed (agent, 2026-12-02), on the maintainer's request of the same day ("write both up as one spec and ADR"). Not yet reviewed. P1 was answered yes by the maintainer on 2026-12-02 at 12:57 ("yes, M8 and move 1.0 to M9"); it can be approved under the delegation after an independent review, with his answers on P2 to P4 for the parts they name (section 11).
- **Decider:** the agent, under the delegation of 2026-11-29 (19:33), for the design once P1 is answered; the maintainer for P1 to P4 (AGENTS.md, "Ask before acting": product decisions, paid calls, changes to the numbers the contract states).
- **Sources:**
  - the maintainer's requirements of 2026-12-02: "the lugos sdk should be designed to be able to extend with a new schema api without to rework on the code" (three wire formats: Chat Completions, Responses, Anthropic Messages), and "lugos should be agnostic and anyone could bring its LLM endpoint from anywhere, with the possibility to bring user id, agent id";
  - [ADR 0002](0002-core-runtime-and-provider-contract.md) (`ModelPort`, section 1; the provider's own adapter, section 8), [ADR 0005](0005-provider-authentication.md) (credentials resolved per attempt, per-run models, credentials never in `ModelRequest`), [ADR 0009](0009-core-size-target.md) (the core's 250 lines for M6 to M8), [ADR 0010](0010-mcp-client-and-otel.md) (`tracedAgent`, content off by default), [ADR 0011](0011-open-responses-and-a2a.md) (the `responses` model; renaming the provider package "left for the M8 placement review");
  - the code at `deb3136`: `packages/core/src/domain/messages.ts` lines 11-18, `model-call.ts` lines 25-58, `transition.ts` lines 401-427 and 497-505, `runtime/agent.ts` lines 69-82; `packages/provider-openai-compatible/src/transport/http.ts` line 56, `provider.ts` lines 47-51, `credentials.ts` lines 7-14; `packages/otel/src/runtime/traced.ts` lines 28-40; `packages/testing/src/contracts.ts` line 93;
  - the live session of 2026-12-02 (decisions, M7 T6): Scaleway answers `422 route_not_supported` on `/v1/responses` for its chat model;
  - primary sources read on 2026-12-02:
    - Messages API: <https://platform.claude.com/docs/en/api/messages> (request body, `metadata`, headers, the Message object and its `stop_reason` values); <https://platform.claude.com/docs/en/api/versioning#version-history> and <https://platform.claude.com/docs/en/api/migration-2026-10-21> (version `2026-10-21`, `temperature`, `top_p` and `top_k` removed, either `x-api-key` or `Authorization: Bearer`); <https://platform.claude.com/docs/en/build-with-claude/thinking#preserving-thinking-blocks> and `#redacted-thinking-blocks`; <https://platform.claude.com/docs/en/build-with-claude/streaming#event-types>; <https://platform.claude.com/docs/en/build-with-claude/structured-outputs>;
    - Chat Completions: `openai/openai-node`, `src/resources/chat/completions/completions.ts` (`ChatCompletionCreateParamsBase`: `user` deprecated, `safety_identifier`, `prompt_cache_key`, `metadata`);
    - Open Responses 2026-04-24, `openapi.json` at `dce9ddb` (`CreateResponseBody`: `safety_identifier` and `prompt_cache_key` of at most 64 characters, `metadata`, `include`, `ReasoningItemParam` with `encrypted_content`); the specification's section on reasoning;
    - OpenTelemetry: `open-telemetry/semantic-conventions-genai` v0.1.0, `docs/registry/attributes/gen-ai.md` (`gen_ai.agent.id`, `gen_ai.agent.name`, Development); `open-telemetry/semantic-conventions` v1.45.0, `docs/registry/attributes/user.md` (`user.id`, Development) and `enduser.md` (`enduser.id`, Deprecated);
    - endpoint authentication: Azure OpenAI (`api-key` header, `?api-version=` on the classic path), Vertex AI's compatible endpoint (an OAuth access token of one hour), Bedrock (SigV4 or short-term keys), Ollama, vLLM and the llama.cpp server (no key, or an optional one).

## Context

The maintainer asks two things of the model boundary. First, a new wire format must be addable without reworking the code. Second, any caller must be able to bring any endpoint, and attach their own user id and agent id to model calls. The research found, at `deb3136`:

- **The boundary is already a port.** The core speaks only `ModelPort` (ADR 0002): a neutral `ModelRequest` in, a stream of `text-delta`, `tool-call`, `finish` and `error` parts out. M7 added Open Responses as a second model of the provider package with **0 core lines** (ADR 0011). A third format is, in structure, one more adapter: a pure request mapping, a pure stream fold, and the shared transport.
- **One thing does not cross the port: what a model must get back.** `AssistantMessage` holds only text and tool calls (`messages.ts:12-15`). Two formats return state that the next model call must carry back unchanged:
  - the Messages API, with extended thinking and tools: "Pass every `thinking` block back to the API complete and unmodified, alongside the `tool_use` block it accompanied… **Required**", with its `signature`, and `redacted_thinking` blocks with their opaque `data`;
  - Open Responses reasoning items, whose `encrypted_content` is "opaque and non-inspectable… intended to be round-trippable"; the specification states no MUST for stateless clients, but the main server's guide asks clients to "pass back the reasoning items returned with the function calls… in their original order". M7 drops them (ADR 0011, section 4), and its research noted that reasoning models lose their reasoning across tool steps.

  Today a Messages adapter with thinking enabled would fail on its second step, and the Open Responses model loses quality on reasoning models. This is the only gap that needs the core.
- **The Messages API differs from the other two in ways an adapter absorbs:**
  - the system prompt is a top-level `system` field; there is no system role;
  - tool results are `tool_result` blocks (`tool_use_id`, `content`, `is_error`) inside a `user` message, and consecutive same-role messages are combined by the server;
  - `max_tokens` is **required**;
  - version `2026-10-21` removed `temperature`, `top_p` and `top_k`: "a request that sends any of them returns a 400 error on every model"; the `anthropic-version` header is mandatory; the key may go as `x-api-key` or `Authorization: Bearer`;
  - `tool_choice` is `auto`, `any`, `tool` (with a name) or `none`; structured output is `output_config.format: { type: 'json_schema', schema }`; there is no `seed`;
  - the stream is `message_start`, then per block `content_block_start`, `content_block_delta` (`text_delta`, `input_json_delta`, `thinking_delta`, `signature_delta`, `citations_delta`) and `content_block_stop`, then `message_delta` and `message_stop`, with `ping` and `error`; unknown events must be tolerated;
  - **usage:** `input_tokens` in `message_start` counts only uncached input, beside `cache_creation_input_tokens` and `cache_read_input_tokens`; output tokens in `message_delta` are cumulative;
  - `stop_reason`: `end_turn`, `max_tokens`, `stop_sequence`, `tool_use`, `pause_turn`, `refusal`, `model_context_window_exceeded`.
- **Bring your own endpoint works, with one defect.** `openAICompatible({ baseURL, apiKey, headers, fetch })` covers a header key (`api-key`), expiring tokens resolved at each attempt, signing through `fetch`, and no key (ADR 0005). But the URL is built as `${baseURL}${path}` (`http.ts:56`): a base URL that carries a query, as the classic `?api-version=` endpoints need, puts the path after the query and sends the request to the wrong URL.
- **Identity per run works through headers only.** `RunOptions.model` takes a per-run model (ADR 0005, section 2), so a run can send `x-user-id` or any header from the caller's closure, and `context` reaches tools and hooks. But the formats put identity in the **body**:
  - Chat Completions: `user` (deprecated), `safety_identifier` ("We recommend hashing their username or email address", at most 128 characters), `prompt_cache_key`, `metadata` (16 pairs);
  - Open Responses: `safety_identifier` and `prompt_cache_key` (at most 64 characters), `metadata`;
  - Messages: `metadata.user_id` ("should be a uuid, hash value, or other opaque identifier… Do not include any identifying information such as name, email address, or phone number").

  The adapter has no way to add a body field except a `fetch` that rewrites the body.
- **Traces carry the agent's name, not its id or a user id.** `tracedAgent` sets `gen_ai.agent.name` and `gen_ai.conversation.id`. The conventions define `gen_ai.agent.id` (stable, caller-assigned; "NOT RECOMMENDED to record in-memory agent instance ids") and `user.id`; `enduser.id` is deprecated. All are at Development stability.
- **Sizes** (non-test lines, at `deb3136`): core 2,063 of 2,300, with 204 of ADR 0009's 250 lines left; `testing` 1,317 of 1,320; `provider-openai-compatible` 971 of 1,150; `otel` within its target.

## Decisions

### 1. The port stays; the core gains one opaque part, *provider data*

```ts
type ProviderDataPart = { readonly type: 'provider-data'; readonly source: string; readonly data: JsonValue }
// ModelStreamPart gains ProviderDataPart; AssistantMessage's content becomes
// readonly (ProviderDataPart | TextPart | ToolCallPart)[]
```

- **What it is.** State a model returns that the next model call must send back as it was: thinking blocks and their signatures, redacted thinking, encrypted reasoning items. The core stores it and replays it; it never reads, merges, measures or edits `data`.
- **`source`** is set by the adapter: its wire format and its model id, for example `messages/p:m` or `open-responses/p:m`. An adapter sends back only the parts whose `source` is its own and ignores the others, so a history that changes model or format stays valid. (A per-run model has the same id as the agent's, ADR 0005, so its parts replay.)
- **Order.** The core keeps provider-data parts in arrival order and puts them **first** in the assistant message, before its text and tool calls. That is the order both formats use for thinking and reasoning before the answer. Interleaved thinking between tool calls is a non-goal (section 10).
- **Where it goes.** Into the assistant message the loop builds (`transition.ts`, `assistantMessage`), so into the history, the run state, the journal and the conversation store, like any message part. **Not into events**: no event carries it, so `@lugos/ag-ui`, `@lugos/a2ui` and the stream a user sees are unchanged. `@lugos/otel` never exports it, whatever its content setting.
- **What it costs.** Provider data can be large (encrypted reasoning). It counts in the request's byte measure, so in the input-token upper bound of the budget; that is conservative and correct.
- **Budget:** at most **40 core lines** for M8 (types, the reply field, the message builder, the run-state shape), from ADR 0009's 204 remaining; the core owner stops and reports at 2,103 lines.
- **Rejected:** a `providerOptions`/`providerMetadata` bag on every part (a second, untyped channel through the whole API, for one need); keeping the provider state inside the adapter (a `ModelPort` is stateless and shared across runs: the state would leak between runs and be lost at resume); re-deriving thinking from text (signatures make it impossible).

### 2. A wire format is an adapter of three parts; the matrix is a deliverable

- A format is a **pure request mapping** (`ModelRequest` to body), a **pure stream fold** (events to parts) and the shared **transport** (credentials, retries, errors, SSE). ADR 0011 already shaped the provider package this way; M8 writes it down as the rule for every format, with the **field-by-field matrix** of the three formats in `docs/context/wire-formats.md`: for each concept (system prompt, user text, tool calls, tool results, tool choice, JSON output, output limit, temperature, seed, finish reasons, usage, provider data, identity), what each format does: *mapped*, *dropped* or *sent back*.
- **The test of extensibility is measured, not argued.** The Messages model (section 3) is written **after** the core change (section 1) lands, and its commit may touch only the provider package, its API snapshot, its README, a changeset and the matrix. Criterion FR-MB1 checks it with `git diff --stat`.

### 3. The Messages API is a third model of the provider package

```ts
provider.messages(modelId, { maxTokens, ...overrides }) // → ModelPort, id `<name>:<modelId>`
```

- **Pinned version `2026-10-21`**, sent as `anthropic-version` by the adapter after the caller's headers, like `content-type`: the version is the wire format, not a credential.
- **Credentials:** `apiKey` goes as `Authorization: Bearer`, which the API accepts; a server that wants `x-api-key` gets it through `headers`, as ADR 0005 already allows.
- **Request mapping:** system messages join, in order, the top-level `system`; user text as `text` blocks; tool results as `tool_result` blocks in a `user` message, a string output as is and other JSON stringified, `is_error` when the result is a failure value; tool calls as `tool_use` blocks with their input parsed (the input is JSON text in lugos; an input that is not a JSON object is sent as `{}` with the original kept nowhere, and this is documented); provider data first, as its blocks; `tool_choice` `auto`, `none`, `required` → `any`, a named tool → `{ type: 'tool', name }`; JSON output → `output_config.format`.
- **`max_tokens`** is required by the API and lugos has no default: `maxTokens` is a **required option** of `messages()` (a `LugosConfigError` without a positive integer). A request's `maxOutputTokens`, which the budget lowers, wins when it is smaller.
- **Not sent:** `temperature` (refused by the pinned version on every model) and `seed` (no field). Documented, like `seed` for Open Responses.
- **Stream fold:** `text_delta` → `text-delta`; a `tool_use` block → one `tool-call` at its `content_block_stop`, its `partial_json` deltas joined (passed through, never repaired); `thinking`/`redacted_thinking` blocks with their deltas and `signature` → one `provider-data` part per block at its stop; `citations_delta`, `ping` and unknown events ignored; an `error` event → an `error` part.
- **Finish:** `end_turn` and `stop_sequence` → `stop`; `tool_use` → `tool-calls`; `max_tokens` and `model_context_window_exceeded` → `length`; `refusal` → `content-filter`; `pause_turn` and anything else → `other`, with `raw` kept; a stream without `message_stop` → `interrupted`.
- **Usage:** `inputTokens` = `input_tokens` + `cache_creation_input_tokens` + `cache_read_input_tokens` (what was really read; the budget needs it); `outputTokens` = the last `message_delta`'s cumulative `output_tokens`.
- **Size:** the provider package's target goes from 1,150 to **1,500** non-test lines (estimate +330 with section 4's changes).
- **Rejected:** a separate package for the Messages API (it would duplicate about 250 lines of transport or make it public API, ADR 0011, section 1); the vendor SDK (a large tree, a default endpoint, and a `ModelPort` mapping of the same size anyway).

### 4. Bring your own endpoint: one fix, one option, one rule

- **URL fix.** The path is joined to the base URL's **path**, and the base URL's query is kept: `https://h/x?api-version=v` with `/chat/completions` gives `https://h/x/chat/completions?api-version=v`. A base URL with a fragment is refused with `LugosConfigError`.
- **`body` option**, beside `apiKey` and `headers`, on the provider and per model:

  ```ts
  body?: Readonly<JsonObject> | Resolvable<Readonly<JsonObject>>
  ```

  - Resolved **at every attempt**, with `headers`, under the same rules (ADR 0005, sections 1 and 3): a later source wins (provider, then per model), shallowly; a callback that throws gives `credentials_unavailable`, not retried, no request sent.
  - Its fields are **added** to the body. A field the model itself may set is **reserved**, whatever this request sets: the model call ends with an `error` part carrying a `LugosConfigError` that names the field, `requestSent: false`. The reserved lists are fixed per format and documented (for example `model`, `messages`, `stream`, `stream_options`, `tools`, `tool_choice`, `response_format`, `max_tokens`, `max_completion_tokens`, `temperature`, `seed` for chat; `model`, `input`, `tools`, `tool_choice`, `text`, `max_output_tokens`, `temperature`, `stream`, `store` for Open Responses; `model`, `system`, `messages`, `tools`, `tool_choice`, `output_config`, `max_tokens`, `stream`, `temperature` for Messages).
  - **What it is for:** `safety_identifier`, `prompt_cache_key` and `metadata` (Chat Completions, Open Responses), `metadata.user_id` (Messages), and any server extension.
- **The rule for identity: the caller sets it, lugos never does.** lugos fills no identity field and no identity header on its own; the caller passes them through `headers` or `body` on a per-run model, so they live only in the caller's closure (ADR 0005, section 2). The READMEs state that a user id sent to a provider is **personal data**, and quote the formats' own advice (an opaque or hashed id, no name, email or phone number).
- **Rejected:** identity fields in `ModelRequest` or in `RunOptions` (the pure state machine builds and measures requests, ADR 0005; and the field differs per format); a `userId` option per format (a policy on the caller's data); passing the run or the step to `Resolvable` (a per-run model already knows its run; no criterion needs more).

### 5. Traces: the caller's agent id and run attributes

- `tracedAgent(agent, { ..., agentId?, runAttributes? })`:
  - `agentId?: string` is recorded as `gen_ai.agent.id` on every span of the agent's runs; it is the caller's stable id, never generated;
  - `runAttributes?: (options: RunOptions<Context>) => Readonly<Record<string, string | number | boolean>>` adds the caller's attributes to the run's span, for example `{ 'user.id': hashedId }`. lugos's own attributes are written after it, so the caller cannot overwrite them.
- Off by default: without these options nothing changes. The README says that `user.id` is personal data and that both conventions are at Development stability.

### 6. Endpoint independence is tested offline

- **A hand-written port:** a test in `@lugos/testing` builds a `ModelPort` of about 20 lines that imports nothing from a provider package, passes `modelPortContract` and drives an agent through one tool call.
- **The endpoint matrix**, one offline test each against a recording `fetch`: a header key without `Authorization`; a base URL with a query; an asynchronous token that changes between attempts; a signing `fetch` that sees the final body; no key at all.
- **Concurrency:** two runs share one provider, each with its per-run model and its own identity in `headers` and `body`; each request carries only its own run's values.

### 7. Live checks are questions

None is an exit criterion. Each needs the maintainer's yes and his key: a Messages API session (thinking with a tool loop, the cache usage fields, `metadata.user_id`), and an Open Responses session on a reasoning model (reasoning items sent back). P4.

### 8. Packages, graph, sizes

- **No new package, no new dependency, no new graph edge.** The Messages model lives in the provider package; `@lugos/testing` gains the hand-written port test and a provider-data scenario; `@lugos/otel` gains two options.
- **Targets:** core: at most +40 (section 1); `provider-openai-compatible` 1,150 → 1,500; `testing` 1,320 → **1,380** (it is at 1,317; the provider-data scenario and `fakeModel` support for provider-data parts are about +45); `otel` unchanged unless its measure shows otherwise at T5, then the ADR is amended.
- **The package name** (P2): it serves three wire formats and keeps a vendor's name. Renaming before the first publication costs nothing to users. Recommended: `@lugos/provider-http`, with `httpProvider(config)` and `openAICompatible` removed; the maintainer decides.

### 9. Assumptions

1. Thinking and reasoning come before the text and tool calls they accompany, in both formats (section 1, order). If a cassette or a live session shows otherwise, the order rule is amended.
2. A server that combines consecutive same-role messages accepts lugos's separate `tool` and `user` messages as one turn (the Messages reference says it combines them).
3. The cumulative `output_tokens` of the last `message_delta` is the call's output.
4. `max_tokens` of the Messages API accepts the values the budget sends (minimum 0 in the reference).

### 10. Non-goals

- Interleaved thinking between tool calls; thinking configuration (`thinking: { type, budget_tokens }`) as a lugos option (a caller sets it through `body`, which reserves no such field); prompt caching marks (`cache_control`); citations; server tools; images and documents; batch and token-counting endpoints; `pause_turn` continuation.
- Reasoning **text** as an event or a lugos part the user sees.
- Any default identity, any automatic id, any identity in events.
- A plugin registry or string-to-format resolution (it would break "no string resolves to a remote service").

### 11. Pending maintainer decisions

- **P1 — Roadmap** (answered yes, 2026-12-02, 12:57: M8 inserted, 1.0 renumbered M9; the delegation's range stays "M2 to M8", so 1.0's specification comes to him). Insert this work as **M8 — Open model boundary** and renumber 1.0 to **M9**, before the API freeze; the delegation's range ("M2 to M8", AGENTS.md) then reads "M2 to M9", or stays "M2 to M8" and 1.0's specification comes to him. ADR 0009's "M6 to M8" cap of 250 core lines reads "M6 to 1.0". Default without an answer: nothing starts.
- **P2 — The provider package's name:** keep `@lugos/provider-openai-compatible`, or rename it before publication (recommended: `@lugos/provider-http`, `httpProvider`).
- **P3 — Naming the Messages API's vendor in public documents.** The format is identified by its owner's name, as "OpenAI-compatible" already is; no comparison is made. Default: the README and this ADR name it as the format's owner only.
- **P4 — Live sessions** (section 7): yes, later or no, and whether he holds a key for the Messages API.

## Alternatives rejected

- **Hexagonal rework of the core** (a new port per format, or a canonical model of every format's features): the port exists and is format-neutral; the only gap is provider data. A larger canonical model would grow with every format and break "a small core".
- **One package per wire format:** duplicated transport, or transport as public API, for three formats that share credentials, retries, errors and SSE.
- **An adapter for another library's provider interface:** it brings that library's defaults and model-string resolution, against "no implicit network call".

## Consequences

- **Public API:** core `ProviderDataPart` and the widened `AssistantMessage` and `ModelStreamPart` (a minor version: a consumer's exhaustive `switch` on parts gains a case); provider `messages()`, the `body` option, the URL fix; `tracedAgent`'s `agentId` and `runAttributes`; testing's provider-data support. Every package that switches over assistant parts (`otel`, `evals`, `hitl`, `ag-ui`) is checked to ignore provider data, by test.
- **The glossary gains** *provider data*, *wire format*, *Messages model* and *caller identity*.
- **Documentation:** `docs/context/wire-formats.md` (the matrix), a "Bring your own endpoint" section in the provider README, the identity and personal-data notes in the provider and otel READMEs.
- **Risk:** a server that enforces the order of thinking blocks differently from section 1's rule rejects the second step; the cassettes and P4 would show it.

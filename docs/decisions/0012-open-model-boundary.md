# ADR 0012 — An open model boundary: wire formats, provider data and caller identity (M8)

- **Status:** Accepted (agent, under the delegation, 2026-12-02, 13:11), after an independent review ("revise": B1 to B5, I1 to I7, M1 to M7, all applied) and its delta review ("approve with changes": C1 to C8 applied). P1 was answered yes by the maintainer; P2, P3 and P4 were answered yes on 2026-12-02 at 13:19 (the package is renamed `@lugos/provider-http`; the vendor may be named as the format's owner; live sessions approved). Requested by the maintainer on 2026-12-02 ("write both up as one spec and ADR"). P1 was answered yes by the maintainer on 2026-12-02 at 12:57 ("yes, M8 and move 1.0 to M9"); it can be approved under the delegation after an independent review, with his answers on P2 to P4 for the parts they name (section 11).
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
    - endpoint authentication, read in the documentation of three cloud services and three local servers (the URLs are in the private notes, as public documents name no vendor): a key in an `api-key` header and a dated `?api-version=` query on a classic path; an OAuth access token valid one hour; signed requests or short-term keys; local servers with no key or an optional one.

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

- **What it is.** State a model returns that the next model call must send back as it was: thinking blocks and their signatures, redacted thinking, encrypted reasoning items. The core stores it and replays it; it never reads, merges, measures or edits `data`, and checks only that it is JSON (`isJsonValue`).
- **`source`** is set by the adapter: its wire format and the provider's `name`, for example `messages/p` or `open-responses/p`, **not the model id**. An adapter sends back only the parts whose `source` is its own: a history that changes format or provider stays valid, and a history that changes model within one provider keeps its blocks, as the Messages API asks ("Don't strip thinking blocks when you switch"; the API drops those it cannot read). A per-run model has the provider's name too (ADR 0005), so its parts replay. The provider's default `name` is `openai-compatible` (`provider.ts:75`): two endpoints left at the default share a `source` and would send each other their blocks, so the README asks for one distinct `name` per endpoint.
- **Order is the adapter's job.** The core keeps provider-data parts in arrival order, first in the assistant message, before its text and tool calls. **The adapter records in `data` where each block stood, from what came before it**, known when the block ends (for the Messages model: whether text came before it, and how many `tool_use` blocks), and rebuilds the format's order when it sends the history back: after the text if text came before it, after that many tool calls. The Messages API needs this: on its current models thinking is on by default and a reply may hold a thinking block "immediately before the `tool_use` … block it introduces", and within the latest assistant message blocks "can't [be] rearrange[d], edit[ed], or partially drop[ped]". The core's merged text part stays one block (assumption 1).
- **Where it lives.** In the assistant message the loop builds (`transition.ts`, `assistantMessage`), so in the run's history and in its serialized state: a resume replays it. **Not in the conversation store** (an exchange is `{ runId, input, output }`, `run-state.ts:15-19`, rebuilt as text by `withHistory`), nor in the journal: a later run of the same conversation starts without it, which is what the formats need (thinking matters within a tool loop). **Not in events**: no event carries it, so `@lugos/ag-ui`, `@lugos/a2ui` and the stream a user sees are unchanged, and `@lugos/otel` never exports it.
- **Hooks see it.** `afterModel(ctx, reply)` and every hook's `ctx.messages` include provider-data parts, like any message part. The core README says so: thinking may hold what the user wrote, and a hook that logs messages logs it.
- **What it costs.** Provider data can be large (encrypted reasoning). It counts in the request's byte measure, so in the input-token upper bound of the budget; that is conservative and correct.
- **Budget:** at most **40 core lines** for M8 (types, the reply field, the `receivePart` case, the message builder, the recovery paths and the JSON check; the review estimates 20 to 28), from ADR 0009's 204 remaining; the core owner stops and reports at 2,103 lines.
- **Rejected:** a `providerOptions`/`providerMetadata` bag on every part (a second, untyped channel through the whole API, for one need); keeping the provider state inside the adapter (a `ModelPort` is stateless and shared across runs: the state would leak between runs and be lost at resume); an ordered reply in the core (more core lines for an order only the adapter understands); re-deriving thinking from text (signatures make it impossible).

### 2. A wire format is an adapter of three parts; the matrix is a deliverable

- A format is a **pure request mapping** (`ModelRequest` to body), a **pure stream fold** (events to parts) and the shared **transport** (credentials, retries, errors, SSE). ADR 0011 already shaped the provider package this way; M8 writes it down as the rule for every format, with the **field-by-field matrix** of the three formats in `docs/context/wire-formats.md`: for each concept (system prompt, user text, tool calls, tool results, tool choice, JSON output, output limit, temperature, seed, finish reasons, usage, provider data, identity), what each format does: *mapped*, *dropped* or *sent back*.
- **The test of extensibility is measured, not argued.** The Messages model (section 3) is written **after** the core change (section 1) lands, in one commit that touches no path under `packages/` but the provider package, no file under `api/` but the provider's snapshot, and nothing under `scripts/` (the size target is raised by T1, before). It is **exit evidence E-1**, checked by the judge with `git show --stat`, not a test: the test images have no git, and a test cannot know its own commit.

### 3. The Messages API is a third model of the provider package

```ts
provider.messages(modelId, { maxTokens, ...overrides }) // → ModelPort, id `<name>:<modelId>`
```

- **Pinned version `2026-10-21`**, sent as `anthropic-version` by the adapter after the caller's headers, like `content-type`: the version is the wire format, not a credential.
- **Credentials:** `apiKey` goes as `Authorization: Bearer`, which the API accepts; a server that wants `x-api-key` gets it through `headers`, as ADR 0005 already allows. The README says to send one credential, not both ("expects one credential for each request").
- **Request mapping:** system messages join, in order, the top-level `system`; user text as `text` blocks; tool results as `tool_result` blocks in a `user` message (the server combines consecutive same-role messages), a string output as is and other JSON stringified, `is_error` when the result is a failure value; tool calls as `tool_use` blocks with their input parsed (an input that is not a JSON object is sent as `{}`, documented); provider data put back where its `data` says (section 1); `tool_choice` `auto`, `none`, `required` → `any`, a named tool → `{ type: 'tool', name }`; JSON output → `output_config.format`.
- **`max_tokens`** is required by the API and lugos has no default: `maxTokens` is a **required option** of `messages()` (a `LugosConfigError` without a positive integer). A request's `maxOutputTokens`, which the budget lowers, wins when it is smaller.
- **Not sent:** `temperature` (the pinned version answers 400 to `temperature`, `top_p` and `top_k` "even at the parameter's default value") and `seed` (no field). Documented, like `seed` for Open Responses.
- **The current models' defaults, documented in the README and the matrix, not worked around:** thinking is on by default and counts in `max_tokens`, so a budget-lowered limit can end a reply with `length`; forced tool use (`tool_choice` `any` or a named tool, so lugos's `required`, a named tool and tool-only answers) is refused with a 400 on some models, which surfaces as a `ProviderError` and `run.error`.
- **Stream fold:** `text_delta` → `text-delta`; a `tool_use` block → one `tool-call` at its `content_block_stop`, its `partial_json` deltas joined (passed through, never repaired; **no delta at all gives `{}`**, a tool without input); `thinking`/`redacted_thinking` blocks with their deltas and `signature` → one `provider-data` part per block at its stop, recording its position; `citations_delta`, `ping` and unknown events ignored; an `error` event → an `error` part.
- **Finish:** `end_turn` and `stop_sequence` → `stop`; `tool_use` → `tool-calls`; `max_tokens` and `model_context_window_exceeded` → `length`; `refusal` → `content-filter`; **`pause_turn` → `interrupted`** with `raw` kept: the reply is unfinished, so the core treats it as incomplete and the run fails with `model_incomplete` (`transition.ts:470-479`) instead of taking it as the answer; continuing a paused turn concerns server tools, a non-goal; anything else → `other`, with `raw`; a stream without `message_stop` → `interrupted`.
- **Usage:** `inputTokens` = `input_tokens` + `cache_creation_input_tokens` + `cache_read_input_tokens`, a null count read as 0 ("Total input tokens … is the summation"; the budget needs what was really read); `outputTokens` = the last `message_delta`'s cumulative `output_tokens`.
- **Size:** the provider package's target goes from 1,150 to **1,500** non-test lines (estimate +330 with section 4's changes).
- **Rejected:** a separate package for the Messages API (it would duplicate about 250 lines of transport or make it public API, ADR 0011, section 1); the vendor SDK (a large tree, a default endpoint, and a `ModelPort` mapping of the same size anyway).

### 3b. Open Responses reasoning items as provider data

- A `reasoning` output item becomes one `provider-data` part (`source: 'open-responses/<name>'`) **only when it carries `encrypted_content`**; it is sent back as the input item `{ type: 'reasoning', summary, encrypted_content }`, at its place before the `function_call` items, **without its `id`** (ADR 0011 sends no item ids) and with no `content` (the input schema allows only null). Raw reasoning text (`content`, as some open-weight models return it) is not sent back.
- `encrypted_content` comes only when the request's `include` holds `reasoning.encrypted_content`; lugos does not send `include` (ADR 0011; some servers refuse it), so a caller who wants reasoning kept sets it through `body` (section 4).

### 4. Bring your own endpoint: one fix, one option, one rule

- **URL fix.** The path is joined to the base URL's **path**, and the base URL's query is kept: `https://h/x?api-version=v` with `/chat/completions` gives `https://h/x/chat/completions?api-version=v`. A base URL with a fragment is refused with `LugosConfigError`. It applies to every endpoint of the provider.
- **`body` option** for the **model calls** (chat, Open Responses, Messages), on the provider and per model; embeddings and transcription (a multipart form) do not take it:

  ```ts
  body?: Readonly<JsonObject> | Resolvable<Readonly<JsonObject>>
  ```

  - Resolved **at every attempt**, with `headers`, under the same rules (ADR 0005, sections 1 and 3): a later source wins (provider, then per model), shallowly; a callback that throws gives `credentials_unavailable`, not retried, whose message now reads "apiKey, headers or body failed".
  - Its fields are **added** to the body. A **reserved** field is one the model sets, or one whose presence would break its stream or its statelessness, whatever this request sets. A static `body` holding one throws `LugosConfigError` when the model is built; a callback returning one ends the model call with an `error` part carrying a `LugosConfigError` that names the field, nothing sent for that attempt, and `requestSent` following the rule of `http.ts` (false only when no earlier attempt was sent). The lists, fixed per format and documented:
    - chat: `model`, `messages`, `stream`, `stream_options`, `n`, `tools`, `tool_choice`, `response_format`, `max_tokens`, `max_completion_tokens`, `temperature`, `seed`;
    - Open Responses: `model`, `input`, `tools`, `tool_choice`, `text`, `max_output_tokens`, `temperature`, `stream`, `store`, `previous_response_id`, `conversation`, `background`;
    - Messages: `model`, `system`, `messages`, `tools`, `tool_choice`, `output_config`, `max_tokens`, `stream`, `temperature`, `top_p`, `top_k`.
  - **What it is for:** `safety_identifier`, `prompt_cache_key` and `metadata` (Chat Completions, Open Responses), `metadata.user_id` (Messages), `include` (section 3b), thinking settings, and any server extension.
- **The rule for identity: the caller sets it, lugos never does.** lugos fills no identity field and no identity header on its own; the caller passes them through `headers` or `body` on a per-run model, so they live only in the caller's closure (ADR 0005, section 2). The READMEs state that a user id sent to a provider is **personal data**, and quote the formats' own advice (an opaque or hashed id, no name, email or phone number).
- **Rejected:** identity fields in `ModelRequest` or in `RunOptions` (the pure state machine builds and measures requests, ADR 0005; and the field differs per format); a `userId` option per format (a policy on the caller's data); passing the run or the step to `Resolvable` (a per-run model already knows its run; no criterion needs more).

### 5. Traces: the caller's agent id and run attributes

- `tracedAgent(agent, { ..., agentId?, runAttributes? })`:
  - `agentId?: string` is recorded as `gen_ai.agent.id` on every span of the agent's runs; it is the caller's stable id, never generated;
  - `runAttributes?: (options: RunOptions<Context>) => Readonly<Record<string, string | number | boolean>>` adds the caller's attributes to the agent span (`invoke_agent`), for example `{ 'user.hash': hashed }`. lugos's own attributes are written after it, so the caller cannot overwrite them.
- Off by default: without these options nothing changes. The README says that `user.id` is personal data, suggests `user.hash` (the convention's own advice when the id is confidential), and says that both conventions are at Development stability.

### 6. Endpoint independence is tested offline

- **A hand-written port:** a test in `@lugos/testing` builds a `ModelPort` of about 20 lines that imports nothing from a provider package, passes `modelPortContract` and drives an agent through one tool call.
- **The endpoint matrix**, one offline test each against a recording `fetch`: a header key without `Authorization`; a base URL with a query; an asynchronous token that changes between attempts; a signing `fetch` that sees the final body; no key at all.
- **Concurrency:** two runs share one provider, each with its per-run model and its own identity in `headers` and `body`; each request carries only its own run's values.

### 7. Live checks are questions

None is an exit criterion. Each needs the maintainer's yes and his key: a Messages API session (thinking with a tool loop, the cache usage fields, `metadata.user_id`), and an Open Responses session on a reasoning model (reasoning items sent back). P4.

### 8. Packages, graph, sizes

- **No new package, no new dependency, no new graph edge.** The Messages model lives in the provider package; `@lugos/testing` gains the hand-written port test and a provider-data scenario; `@lugos/otel` gains two options.
- **Targets:** core: at most +40 (section 1); `provider-openai-compatible` 1,150 → 1,500; `testing` 1,320 → **1,380** (it is at 1,317; the provider-data scenario and `fakeModel` support for provider-data parts are about +45); `otel` 350 → **400** (it is at 328; the two options are about +25).
- **The package name** (P2): it serves three wire formats and keeps a vendor's name. Renaming before the first publication costs nothing to users. Recommended: `@lugos/provider-http`, with `httpProvider(config)` and `openAICompatible` removed; the maintainer decides.

### 9. Assumptions

1. The Messages API accepts the core's merged text as one `text` block between the thinking and `tool_use` blocks it stood among; a reply with several text blocks is rare. A live session (P4) or a refusal would amend this.
2. The cumulative `output_tokens` of the last `message_delta` is the call's output.
3. A hosted Open Responses server accepts a reasoning input item without its `id` when `store` is false. Unverified (P4).

Confirmed by the reference, no longer assumptions: consecutive same-role messages are combined by the server; `max_tokens` has a minimum of 0.

### 10. Non-goals

- Thinking configuration (`thinking: { type, budget_tokens }`) as a lugos option (a caller sets it through `body`, which reserves no such field); prompt caching marks (`cache_control`); citations; server tools; ~~images and documents~~ *(superseded by [ADR 0025](0025-multimodal-message-parts.md) on 2026-12-10: `image` and `document` blocks with base64 or URL sources, in user messages and `tool_result` content)*; batch and token-counting endpoints; `pause_turn` continuation.
- Reasoning **text** as an event or a lugos part the user sees.
- Any default identity, any automatic id, any identity in events.
- A plugin registry or string-to-format resolution (it would break "no string resolves to a remote service").

### 11. Pending maintainer decisions

- **P1 — Roadmap** (answered yes, 2026-12-02, 12:57: M8 inserted, 1.0 renumbered M9; the delegation's range stays "M2 to M8", so 1.0's specification comes to him). Insert this work as **M8 — Open model boundary** and renumber 1.0 to **M9**, before the API freeze; the delegation's range ("M2 to M8", AGENTS.md) then reads "M2 to M9", or stays "M2 to M8" and 1.0's specification comes to him. ADR 0009's "M6 to M8" cap of 250 core lines reads "M6 to 1.0". Default without an answer: nothing starts.
- **P2 — The provider package's name:** keep `@lugos/provider-openai-compatible`, or rename it before publication (recommended: `@lugos/provider-http`, `httpProvider`).
- **P3 — Naming the Messages API's vendor in public documents**, the READMEs and the ADRs (this one cites its documentation, as ADRs 0002 and 0011 cite theirs). The format is identified by its owner's name, as "OpenAI-compatible" already is; no comparison is made. Default: the documents name it as the format's owner only.
- **P4 — Live sessions** (section 7): yes, later or no, and whether he holds a key for the Messages API.

## Alternatives rejected

- **Hexagonal rework of the core** (a new port per format, or a canonical model of every format's features): the port exists and is format-neutral; the only gap is provider data. A larger canonical model would grow with every format and break "a small core".
- **One package per wire format:** duplicated transport, or transport as public API, for three formats that share credentials, retries, errors and SSE.
- **An adapter for another library's provider interface:** it brings that library's defaults and model-string resolution, against "no implicit network call".

## Consequences

- **Public API:** core `ProviderDataPart` and the widened `AssistantMessage` and `ModelStreamPart` (a minor version: a consumer's exhaustive `switch` on parts gains a case); provider `messages()`, the `body` option, the URL fix; `tracedAgent`'s `agentId` and `runAttributes`; testing's provider-data support.
- **Every reader of assistant parts handles provider data, by test:** the core's tool-call extraction and recovery paths (`transition.ts:281-285`, `run-state.ts:175`), the chat model (which never sends it) and the Open Responses mapping (`request.ts:24-27`, `responses-request.ts:22-26`), and testing's contracts (`contracts.ts:142`: the abort check lets a provider-data part come before an abort, like any part that is not text or a tool call). rag's `cited` is the caller's callback over the reply and reads what the caller chooses. `otel`, `evals`, `hitl` and `ag-ui` fold events, which never carry it.
- **The glossary gains** *provider data*, *wire format*, *Messages model* and *caller identity*.
- **Documentation:** `docs/context/wire-formats.md` (the matrix), a "Bring your own endpoint" section in the provider README, the identity and personal-data notes in the provider and otel READMEs.
- **Risk:** a server that enforces the order of thinking blocks differently from section 1's rule rejects the second step; the cassettes and P4 would show it.

## Amendment 2026-12-02: after T2

Recorded at T2 (decisions, 14:00):

- **"No event carries it" has one exception, by design:** the `interrupt` event's `state` and `RunResult.state` are the serialized run state, which a resume needs whole, so they hold the provider-data parts of the history (FR-PD2). It goes where the caller stores that state, like the rest of the history; `@lugos/ag-ui` maps an interrupt to its approval requests only, never to the state, so no client receives it. The core README and the changeset say so.
- **Provider data that is not JSON** ends the run at once with `run.error`, code **`provider_data_invalid`** (a `LugosError`), the model call charged, as an `error` part does; only `type`, `source` and `data` are kept from each part.
- **The contract suite's tool-call scenario** now starts with a `provider-data` part, instead of a new scenario that every provider would need cassettes for; each provider's contract cassettes therefore need not stream one, and the scenario checks that the port passes it through when its script holds one.
- Core at 2,083 lines (+20 of the 40 allowed); `testing` at 1,318.

## Amendment 2026-12-02: after T3a and T5

- **P2 is done (T3a):** the package is `@lugos/provider-http` in `packages/provider-http/`, its factory `httpProvider(config)`, its types `HttpProviderConfig` and `HttpProvider`; `openAICompatible` and the `OpenAICompatible*` types are gone. Where this ADR and the M8 specification name `provider-openai-compatible`, read `provider-http`; the specification's paths were amended. The ADRs before this one keep the old name, which was the package's name when they were written.
- **The default `name` stays `openai-compatible`** (the provider part of model ids when the caller gives none), because T3a changes no behaviour; it now labels the default rather than the package. Changing it would change every default model id, span attribute and recorded id; it is left as is.
- **T5:** `TraceOptions` gained a `Context` type parameter, so that `runAttributes` receives the run's typed `RunOptions<Context>`. FR-PD4's span half passed before any change, as NFR-1 expected: no event carries provider data, so no span can.

## Amendment 2026-12-02: raw reasoning text, opt-in (after T7)

The maintainer's decision of 2 Dec, after the T7 session against a hosted Open Responses endpoint serving an open-weight reasoning model: that server refuses `include` with a 400, and returns reasoning items with raw `reasoning_text` content and no `encrypted_content`, which section 3b drops, so a reasoning model there loses its reasoning between the steps of a tool loop.

- **`responses(modelId, { reasoningText: true })`** keeps a reasoning item's raw `reasoning_text` content as provider data, and sends it back as the item's `content`, beside its `summary` and its `encrypted_content` when it has one. Only the `reasoning_text` parts are kept, as `{ type, text }`.
- **Off by default, per model.** The Open Responses 2026-04-24 input schema allows only `null` for a reasoning item's `content` (`ReasoningItemParam`), so this is an extension outside the format: a strict server may refuse the request. Section 3b stays the default.
- **Off means not kept:** without the option, raw text is neither stored in the run's history nor seen by hooks nor counted in the request's byte measure. A model without the option sends back no raw text, even from provider data a model with it stored, for example in a resumed state.
- **The pinned-schema check (FR-OR2)** lists the one deviation of the new cassette, `body.input[1].content`, beside the malformed cassette it already listed, so that any other deviation still fails.
- Criterion **FR-OR13**; that endpoint's acceptance of the raw text sent back is a T7 live case, not a criterion.

## Amendment 2026-12-02: `output_config` through `body` (after T7)

The T7 Messages session showed that effort, which governs how much current models think, is `output_config.effort`, and section 4 reserved the whole of `output_config` because lugos sets `output_config.format` for JSON output; so a caller could not set effort, although this ADR lists thinking settings among `body`'s uses. The maintainer's decision of 2 Dec:

- **A reserved field may be nested:** `MESSAGES_RESERVED` holds `output_config.format`, not `output_config`. A caller's `body` (static or resolved) may set `output_config`; setting `output_config.format` is refused like any reserved field, the error naming `output_config.format`.
- **Merging:** the caller's fields win at the top level, as before; an object that both the model call and the caller set, under a nested reservation, is merged one level deep, the model call's fields winning (they are the reserved ones). Without a JSON response format, the caller's `output_config` goes as it is.
- Criterion **FR-MSG8**. The provider's size target is raised from 1,500 to 1,550 lines by the maintainer, for this and FR-OR13.

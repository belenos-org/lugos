# Wire formats

The three wire formats `@lugos/provider-http` speaks, concept by concept ([ADR 0012](../decisions/0012-open-model-boundary.md), section 2). Each format is an adapter of three parts:

- a **pure request mapping** (`ModelRequest` to body): `mapping/request.ts`, `mapping/responses-request.ts`, `mapping/messages-request.ts`;
- a **pure stream fold** (events to parts): `mapping/stream.ts`, `mapping/responses-stream.ts`, `mapping/messages-stream.ts`;
- the **shared transport** (credentials, `body`, retries, errors, SSE): `transport/`.

A new format adds one mapping, one fold and one model file, and touches nothing outside the provider package: M8 measured it on the Messages model (exit evidence E-1, commit `7ac172b`).

In the tables, *mapped* means lugos sends or reads it, *dropped* means it ignores it, and *sent back* means it returns it unchanged at the next model call.

## The request

| Concept | Chat Completions (`chat`) | Open Responses 2026-04-24 (`responses`) | Messages API 2026-10-21, defined by Anthropic (`messages`) |
|---|---|---|---|
| Path | `POST /chat/completions` | `POST /responses` | `POST /messages`, with `anthropic-version: 2026-10-21` set after the caller's headers |
| System messages | `system` messages, in place | `system` input items, in place, never `instructions` | joined, in order, into top-level `system` as text blocks |
| User text | a string, or text parts | `input_text` parts | `text` blocks |
| Assistant text | `content`, merged | an assistant `message` item with `output_text` | one `text` block |
| Tool calls | `tool_calls`, arguments as text | `function_call` items, arguments as text, no item id | `tool_use` blocks, input parsed (not an object: `{}`) |
| Tool results | `tool` messages, JSON as text | `function_call_output` items, JSON as text | `tool_result` blocks in a `user` message, JSON as text |
| Tool error | dropped (its value as text) | dropped (its value as text) | mapped: `is_error: true` |
| Tool definitions | `function` tools | `function` tools, `strict: false` | `name`, `description`, `input_schema` |
| Tool choice `auto`, `none` | mapped | mapped | `{ type: 'auto' }`, `{ type: 'none' }` |
| Tool choice `required` | mapped | mapped | `{ type: 'any' }`; refused with a 400 by some models |
| Named tool | `{ type: 'function', function: { name } }` | `{ type: 'function', name }` | `{ type: 'tool', name }`; refused with a 400 by some models |
| JSON output | `response_format.json_schema` | `text.format.json_schema` | `output_config.format.json_schema`, added to the caller's `output_config` (effort, for example) |
| Output limit | `max_tokens` or `max_completion_tokens` (`maxTokensField`) | `max_output_tokens`, as is, even below 16 | `max_tokens`: the model's required `maxTokens`, or the request's limit when smaller |
| Temperature | mapped | mapped | dropped: version 2026-10-21 refuses it |
| Seed | mapped | dropped: no field | dropped: no field |
| Statelessness | the whole history | the whole history, `store: false`, no `previous_response_id` | the whole history |
| Caller fields (`body`) | mapped, reserved fields refused | mapped, reserved fields refused | mapped, reserved fields refused; `output_config` open but for its `format` |

## The stream

| Concept | Chat Completions | Open Responses | Messages API |
|---|---|---|---|
| Text | each `content` delta | each `output_text.delta` | each `text_delta` |
| Tool calls | assembled by `index`, at the end | assembled by `output_index`, at the end; terminal-only calls after them | one per `tool_use` block, at its stop; no delta gives `{}` |
| Finish: natural end | `stop` | `completed`: `stop`, or `tool-calls` after a call | `end_turn`, `stop_sequence`: `stop` |
| Finish: tool calls | `tool_calls` | (see above) | `tool_use`: `tool-calls` |
| Finish: limit | `length` | `incomplete` `max_output_tokens`: `length` | `max_tokens`, `model_context_window_exceeded`: `length` |
| Finish: filter | `content_filter` | `incomplete` `content_filter` | `refusal`: `content-filter` |
| Finish: unfinished | no finish reason and no `[DONE]`: `interrupted` (with `[DONE]`: `other`) | no terminal event: `interrupted` | `pause_turn` (`raw` kept) or no `message_stop`: `interrupted` |
| Usage | the last reported `usage` | the terminal response's `usage` | input: `input_tokens` + cache writes + cache reads; output: the last `message_delta` |
| Errors in the stream | an error envelope | `error`, `response.failed` | `error` event |
| Ignored | everything else | refusals, annotations, logprobs, unknown events | `ping`, `citations_delta`, unknown events |

## Provider data

| Concept | Chat Completions | Open Responses | Messages API |
|---|---|---|---|
| What comes out | nothing | a `reasoning` item with `encrypted_content` (asked with `body: { include: ['reasoning.encrypted_content'] }`), or with raw `reasoning_text` content when the model sets `reasoningText` | each `thinking` and `redacted_thinking` block, with its signature |
| `source` | none | `open-responses/<name>` | `messages/<name>` |
| `data` | none | `{ item: { type, summary, encrypted_content?, content? }, text, calls }` | `{ item: <the block>, text, calls }` |
| What goes back | nothing | the item, without `id`, after the text and the calls that came before it; its raw `content` only with `reasoningText`, outside the 2026-04-24 schema | the block unchanged, at its place among the text and the tool calls (the reply's text goes back as one block, so a block between two texts goes after the joined text) |
| Another format's or provider's data | dropped | dropped | dropped |

Observed on a hosted Open Responses endpoint serving an open-weight reasoning model (M8 T7, 2 Dec 2026): `include` is refused with a 400 (`'include' is not supported`); without it, reasoning items carry their raw text (`reasoning_text` content) and no `encrypted_content`, so lugos drops them unless the model sets `reasoningText`, and the tool loop still completes. Ask for `include` only from a server that supports it.

`text` and `calls` record what came before the item in its reply, so that the adapter rebuilds the format's order from the core's (provider data first). Two endpoints left at the default `name` share a `source`: give each its own.

## Identity

| Concept | Chat Completions | Open Responses | Messages API |
|---|---|---|---|
| End-user id | `safety_identifier` through `body` | `safety_identifier` through `body` | `metadata.user_id` through `body` |
| Other caller metadata | `metadata`, `prompt_cache_key` through `body` | `metadata`, `prompt_cache_key` through `body` | through `body` |
| Cache hints (M13) | `prompt_cache_key` through `body`; reads as `cachedInputTokens` | `prompt_cache_key` through `body` (at most 64 characters); reads as `cachedInputTokens` | top-level `cache_control: { type: 'ephemeral' }` through `body`; reads and writes as `cachedInputTokens` and `cacheWriteInputTokens`; no per-message mark |
| Credentials | `Authorization: Bearer` from `apiKey`, or any header from `headers` | same | same; a server that wants `x-api-key` gets it through `headers` |

lugos never sets an identity field or header on its own: the caller passes them, per run, through a per-run model's `headers` or `body`. A user id sent to a provider is personal data: send an opaque or hashed id.

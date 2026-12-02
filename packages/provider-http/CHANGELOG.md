# @lugos/provider-http

## 0.9.0

### Minor Changes

- b83dd44: `@lugos/core` enforces budgets: each request carries the largest `maxOutputTokens` that fits the remaining tokens and money, a model call that cannot fit is not made, missing usage is charged at its worst case, and `usage` events carry `cost`. `@lugos/provider-http` adds `embedding(modelId)` and `transcription(modelId)`. Breaking: `ProviderError` now extends `LugosError` with `code: 'provider_error'`; the provider's own code moved to `providerCode`.
- 64c8437: `@lugos/core` runs tools: `AgentConfig` takes `tools` and `maxParallelTools`, results follow call order, and tool failures go back to the model as error results. `@lugos/testing` adds `fakeModel`, `fixedClock`, `sequentialIds` and the `@lugos/testing/contracts` entry (`modelPortContract`, `modelPortScenarios`). `@lugos/provider-http` adds `httpProvider({ baseURL, apiKey })` with streaming chat, tool calls, JSON output, retries and `ProviderError`.
- b8bc402: Authentication modes (ADR 0005). `apiKey` is optional and may be asynchronous; `headers` may be a callback; both receive `{ signal }` and are resolved at every attempt, retries included. `chat`, `embedding` and `transcription` take per-model `CredentialOptions`, applied after the provider's, for a personal key per run through `RunOptions.model`. Without `apiKey` and without an `authorization` header, no `Authorization` header is sent. Headers merge case-insensitively, and the adapter now sets `content-type` and `accept` last. A credential that cannot be resolved is no longer retried as a network error: it fails at once with `ProviderError` code `credentials_unavailable`, `retryable: false`, and the stream's `error` part carries `requestSent: false` when nothing was sent. New exports: `CredentialOptions`, `Resolvable`, `ProviderErrorCode`. Breaking: `ProviderError.code` may now be `credentials_unavailable`; caller `content-type` and `accept` headers no longer override the adapter's.
- da9c9de: Add the `maxTokensField` option (`'max_tokens'`, the default, or `'max_completion_tokens'`): the chat request field that carries `maxOutputTokens`. Any other value throws `LugosConfigError`.
- e7c165b: Add `responses(modelId)`, a stateless Open Responses 2026-04-24 model that shares the provider's credentials, retries and errors: each model call sends the whole history with `store: false`.
- 7ac172b: A Messages API model (ADR 0012, section 3): `provider.messages(modelId, { maxTokens })` speaks version `2026-10-21` over `POST /messages`, with the provider's credentials, retries, errors and `body`. `maxTokens` is required. Thinking and redacted thinking blocks come out as provider data (`messages/<name>`) and go back unchanged, at their place, at the next model call. `temperature` and `seed` are not sent; `pause_turn` finishes `interrupted`; input usage counts the cache reads and writes. New type: `MessagesOptions`.
- a0e7b0c: A Messages model's `body` may now set `output_config`, for example `{ output_config: { effort: 'high' } }`; lugos adds its `format` to it for a JSON response format. Only `output_config.format` is reserved.
- 671fd33: Bring your own endpoint (ADR 0012, sections 3b and 4). The base URL's query is kept after each path (`https://h/x?api-version=v` gives `https://h/x/chat/completions?api-version=v`), and a base URL with a fragment is refused. A `body` option, on the provider and per model (`chat(modelId, { body })`, `responses(modelId, { body })`), adds the caller's fields to every model call's body, resolved at every attempt; the fields a model sets are reserved and refused with `LugosConfigError`. The Open Responses model keeps reasoning items that carry `encrypted_content` as provider data and sends them back, without their id or raw content. The `credentials_unavailable` message now reads "apiKey, headers or body failed". New types: `ModelOptions`, `BodyOption`.
- c3e1f47: The provider package is renamed `@lugos/provider-http` (ADR 0012, P2): it serves several wire formats, not one vendor's. `openAICompatible(config)` becomes `httpProvider(config)`, and the types `OpenAICompatibleConfig` and `OpenAICompatibleProvider` become `HttpProviderConfig` and `HttpProvider`. Behaviour is unchanged, the default `name` (`openai-compatible`) included. Nothing was published under the old name.
- 838c1fb: `responses(modelId, { reasoningText: true })` keeps a reasoning item's raw `reasoning_text` content as provider data and sends it back as the item's `content`, for servers that return reasoning as raw text and refuse `include`. Off by default: the Open Responses 2026-04-24 input schema allows no reasoning content, so a strict server may refuse it. Without the option the raw text is not kept. New type: `ResponsesOptions`.
- lugos 0.9.0, the first published release. Every `@lugos/*` package shares one version. The public API is the one 1.0 will freeze, but 0.9 makes no stability promise yet: until 1.0.0, a breaking change is a minor release and anything else a patch, as [docs/versioning.md](https://github.com/belenos-org/lugos/blob/main/docs/versioning.md) says. Each package has a guide in `docs/guides/`, and `docs/standards.md` lists the standards it follows and their versions. Each archive ships its licence texts and a CycloneDX SBOM.
- 217eaa2: Every type named in a public signature is now exported by its entry point, so callers can name it (ADR 0013, section 1): `ApprovalPredicate`, `CheckpointPoint` and `ToolOutcome` from `@lugos/core`; `DeskOptions`, `InterruptEvent` and `Parsed` from `@lugos/hitl`; `Fetch` from `@lugos/mcp` and `@lugos/a2a`; `JsonObject` and `MaxTokensField` from `@lugos/provider-http`. `check-api` now fails when an entry point's export names a type that entry point does not export.

### Patch Changes

- 8d9f573: The budget is a mechanism: lugos computes no money (decision G4, ADR 0002 amendment of 2026-11-30). Breaking: `@lugos/core` removes `Budget.maxCost`, `AgentConfig.prices`, the `Money`, `Price` and `PriceTable` types, and `cost` from the `usage` event, `RunResult` and `SerializedRunState`; `@lugos/evals` removes the `costUnder` scorer; `@lugos/ag-ui`'s `CUSTOM lugos.usage` value is `{ usage }` only. `maxSteps`, `maxInputTokens` and `maxOutputTokens` stay. New: `StepContext.usage`, the run's usage so far, so that a `beforeModel` hook applies the caller's own quota or price policy by denying the model call. A reported token count that is not a non-negative integer (negative, fractional, `NaN`, infinite) is no longer trusted: it is charged at its worst case and the usage is marked `estimated`. The provider's documentation no longer calls a model id the key of a price table.
- a964281: Open Responses: argument deltas are matched to their function call by `output_index`, so two calls with empty item ids no longer share arguments, and a done item without `arguments` keeps the arguments its deltas built.
- 3cfd00a: Every package declares `"engines": { "node": ">=22" }`, the oldest Node line it is tested on. CI now also runs the test suite on Node 24 and Node 26. Bun is not declared in `engines`, because package managers do not enforce that key; the README states the supported Bun version.
- 6cbc8e7: `@lugos/provider-http` no longer merges streamed tool calls that carry no `index`: a fragment with a new `id` starts a new call, and a fragment with neither `index` nor `id` continues the last call. `@lugos/elysia` calls `approvals.canAnswer(actor, record, answer)` with the answer each resume entry gives, `{ answer: 'approved', input? }` or `{ answer: 'denied', reason? }`, so an application can let an actor approve without editing the tool input, or refuse denials. A `canAnswer` that ignores the new parameter keeps working unchanged.
- Updated dependencies [8d9f573]
- Updated dependencies [b83dd44]
- Updated dependencies [f3f1a10]
- Updated dependencies [37cda99]
- Updated dependencies [a9107a9]
- Updated dependencies [9e0efdd]
- Updated dependencies [1f18c71]
- Updated dependencies [89274f4]
- Updated dependencies [64c8437]
- Updated dependencies [c8a4578]
- Updated dependencies [c8a4578]
- Updated dependencies [c8a4578]
- Updated dependencies [3263b66]
- Updated dependencies [b2f37db]
- Updated dependencies [ad1776c]
- Updated dependencies [7b950d3]
- Updated dependencies [307b7dc]
- Updated dependencies [c07e7fc]
- Updated dependencies [2dc061d]
- Updated dependencies [c973b5c]
- Updated dependencies [d57bea3]
- Updated dependencies [538b5cc]
- Updated dependencies
- Updated dependencies [217eaa2]
- Updated dependencies [ca9e814]
- Updated dependencies [bbe3828]
- Updated dependencies [3cfd00a]
  - @lugos/core@0.9.0

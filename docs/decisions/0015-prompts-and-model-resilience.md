# ADR 0015 — Prompts and model resilience (M12)

- **Status:** Accepted (2026-12-03) by the agent under the delegation (decisions, 19:33; extended to M12 on 2026-12-03), after a delta review with no blocking finding. Proposed the same day, and revised the same day after independent review 1 (verdict "revise": B1, I1 to I4, M1 to M10, all applied; then a delta review: I-a, I-b, M-a to M-e applied). The agent may approve it under the delegation of 2026-12-03, after an independent review with no blocking finding; the status line will then record that review. The placement and the size targets are the maintainer's (decisions, 3 Dec, "M12 placement and size targets").
- **Decider:** the maintainer for the new package, the core envelope and the size targets (AGENTS.md: a new package needs an ADR, and the numbers of the contract are his); the agent, under the delegation, for the design.
- **Sources:**
  - **Plan and earlier ADRs:**
    - the roadmap row M12 in `plan.md`, and the M12 specification;
    - [ADR 0002](0002-core-runtime-and-provider-contract.md): `ModelPort`, failures as values;
    - [ADR 0008](0008-durable-runs.md): idempotency keys and the `idempotent` declaration;
    - [ADR 0009](0009-core-size-target.md): type-only ports stay in the core (section "Alternatives rejected"), and each milestone caps core growth with a tripwire;
    - [ADR 0010](0010-mcp-client-and-otel.md): `@lugos/otel`, conventions `v0.1.0`, content off by default;
    - [ADR 0012](0012-open-model-boundary.md): a port is stateless and shared across runs (line 63), a hand-written port passes the contract (line 120), Messages input tokens are summed (line 84);
    - [ADR 0013](0013-one-point-zero.md): what the public API is (line 25) and how changes are classed (lines 37-43); `docs/versioning.md`, "Before 1.0".
  - **The code at `5769429`:**
    - `packages/core/src/ports/model.ts:5-13` (`ModelPort`, abort rule);
    - `packages/core/src/domain/model-call.ts:25-34` (`ModelRequest`), `:49-59` (`ModelStreamPart`), `:65-87` (`requestByteLength`);
    - `packages/core/src/domain/usage.ts:9-29`;
    - `packages/core/src/domain/transition.ts:402-438` (parts handled at once; an `error` part fails the run), `:445-463` (`charge` rebuilds `Usage` from two counts), `:471-491` (incomplete replies), `:878-884` (charging on failure);
    - `packages/core/src/runtime/loop.ts:161-189` (the shell streams the port with the run's signal), `:186` (on abort, `parts.return()` is called without being awaited);
    - `packages/core/src/domain/budget.ts:20-23` and `transition.ts:384-389` (the remaining output allowance goes into `request.maxOutputTokens`);
    - `packages/core/src/domain/json.ts:17` (`isJsonValue`, not exported) and `transition.ts:406` (non-JSON provider data fails the run);
    - `packages/core/src/runtime/agent.ts:216-224` (a per-run model keeps the agent model's `id`), `:231` (instructions become the system message of a new run);
    - `packages/core/src/ports/tool.ts:8-20` (`idempotencyKey`), `:31-43` (`idempotent`);
    - `packages/core/src/domain/tool-call.ts:28-35` (tool error codes);
    - `packages/tools/src/runtime/define-tool.ts:58-80` (`tool_timeout` is a value), `:72-75` (a timed-out attempt keeps running);
    - `packages/provider-http/src/mapping/errors.ts:7-9` (`isRetryableStatus`), `:12` (`ProviderErrorCode`), `:31-46` (`ProviderError`, `retryable`), `:58-87` (envelopes; `:66` collapses `code ?? type`);
    - `packages/provider-http/src/transport/http.ts:62-120` (attempts and retries);
    - `packages/provider-http/src/mapping/stream.ts:39-48`, `responses-stream.ts:112-121`, `messages-stream.ts:125-133` and `:157-171` (usage per wire format);
    - `packages/otel/src/runtime/traced.ts:22-31` (`TraceOptions`), `packages/otel/test/support/conventions.ts:116-129` (prompt attributes marked omitted);
    - `packages/testing/src/contracts.ts:95-161` (`modelPortContract`), `packages/testing/src/random.ts:16` (`seededRandom`);
    - `dependency-graph.json`, `scripts/lib/deps.ts:50` (ambient names), `scripts/lib/size.ts:20-34`;
    - `examples/guides.test.ts:33`, six other tests, `docs/releasing.md`, `docs/versioning.md:7` and the root README, which count or list 13 packages.
  - **The OpenTelemetry GenAI semantic conventions `v0.1.0`** (`open-telemetry/semantic-conventions-genai`, commit `d0e74ba`), all Development: `docs/gen-ai/client-inference.md:82` (`gen_ai.prompt.name`, conditionally required), `:83` (`gen_ai.prompt.version`), `:106` (`gen_ai.usage.cache_read.input_tokens`, recommended "when available and non-zero"), `:107` (`gen_ai.usage.cache_write.input_tokens`), `:113` (`gen_ai.usage.reasoning.output_tokens`); `docs/registry/attributes/gen-ai.md:36-38` and notes [21], [49], [50], [54] to [56] (detail counts are included in the totals). `main` at `c95bb3b` changes none of them.
  - **Wire formats, read on 2026-12-03:**
    - Open Responses 2026-04-24: the vendored `openapi-excerpt.json:2344-2368` (`input_tokens_details.cached_tokens` and `output_tokens_details.reasoning_tokens`, required), `:1130-1136` (`truncation: disabled` gives a 400), and the specification's error types;
    - Messages API: <https://platform.claude.com/docs/en/api/messages/create> (usage: `cache_read_input_tokens`, `cache_creation_input_tokens`, `output_tokens_details.thinking_tokens`), <https://platform.claude.com/docs/en/api/errors> (429, 529 `overloaded_error`, `x-should-retry`), <https://platform.claude.com/docs/en/api/rate-limits> (the format's owner is named per ADR 0012, P3); the recorded session `live-m8/messages/cache/002`, whose `message_delta` carries `thinking_tokens: 7`;
    - Chat Completions: the API reference (`prompt_tokens_details`, `completion_tokens_details`) and the error-code guide (`insufficient_quota`, spend-limit codes, `server_is_overloaded`); the URLs are in the private notes. The code `context_length_exceeded` is observed practice, not documented.
  - **Established practice** (the product pages are in the private notes): a model gateway's per-error fallback chains; an SDK's response-caching guide (key on provider, model and parameters; store the parts; replay them as a stream); two prompt registries (immutable versions, movable labels, a 60 s label cache served stale while it revalidates, a bundled fallback); RFC 5861 (`stale-while-revalidate`, `stale-if-error`); draft-ietf-httpapi-idempotency-key-header-09; M. Brooker, "Timeouts, retries, and backoff with jitter" (retry at one layer; jitter).

## Context

M12 gives applications the mechanisms they need to run against real providers: prompts that change without a release, model calls that survive a failing provider, replies that are not paid twice, rate limits that hold, tools that are retried only when that is safe, and usage and errors that say what happened. Seven facts from the code constrain the design.

1. **A part cannot be withdrawn.** The shell yields each model part as it arrives (`loop.ts:175`), the core emits text at once when text is live, and an `error` part fails the run whatever came before (`transition.ts:419`, `:436-437`). A fallback can therefore switch ports only before the first part.
2. **The answering model is invisible.** `run.started.model` and the spans show the agent model's `id`, and a per-run model must keep it (`agent.ts:216-224`). A combinator's `id` is what traces show.
3. **`charge()` drops every usage field but two** (`transition.ts:445-463`), so new counts need core lines.
4. **`ProviderError` lives in provider-http, not in the core.** Its code union and `retryable` are provider-http's (`errors.ts:12`, `:31-46`). The core has no provider error codes: `run.error` is a `SerializableError` (`core/domain/errors.ts:25-29`), built by `toSerializableError` (`:32-38`), which keeps the error's `name`, `message` and string `code`, whatever the adapter set. New codes therefore cost the core nothing.
5. **The memory adapters and contract suites live in `@lugos/testing`, which may import only the core** (`dependency-graph.json`). A contract for a port declared outside the core must type it structurally, or add an edge.
6. **`Tool.idempotent` and `ToolContext.idempotencyKey` already exist** (`tool.ts:8-20`, `:37-38`). Calling `execute(input, ctx)` again with the same `ctx` retries under the same key, inside the one journal entry a durable run already began.
7. **Room is short.** At `5769429`: core 2,088 of 2,300, provider-http 1,529 of 1,550, otel 377 of 400, testing 1,318 of 1,380, tools 166 of 500.

## Decisions

### 1. One new package, `@lugos/models`, and the size targets

The model combinators and the prompt source cache go into a new package, `@lugos/models`. Neither belongs in an existing one:

- the **core** would spend on runtime code the room M13 and M14 need, and ADR 0009 keeps it for decisions and port types;
- **provider-http** is a wire-format layer, and the combinators work over any `ModelPort`;
- **testing** is test-only for other packages;
- **tools** has room, but no reader would look for `fallbackModel` there.

`@lugos/models` depends on `@lugos/core` only. Its graph entry is:

```json
"@lugos/models": {
  "lugos": ["@lugos/core"],
  "external": [],
  "test": ["@lugos/testing"],
  "layers": ["domain", "runtime"],
  "pure": ["domain"],
  "ambient": ["runtime/hash.ts"]
}
```

`runtime/hash.ts` is its only ambient file: it holds the SHA-256 digest of the default cache key (`crypto.subtle`, as in rag's `runtime/fingerprint.ts`). The package reads no clock (the caller passes one), no randomness, and starts no timer.

**Estimate, in non-test lines:**

| Part | Package | Lines | Task |
|---|---|---|---|
| `Usage` detail fields, `addUsage`, `charge()` | core | 12 | T2 |
| Usage on three wire formats | provider-http | 25 | T3 |
| Error codes, `retryable`, `x-should-retry` | provider-http | 40 | T4 |
| Types and entry point | models | 35 | T5 |
| Prompt source port types | models | 15 | T8 |
| `fallbackModel`, `routedModel` | models | 60 | T5 |
| `cachedModel` with the hash, `rateLimited` | models | 105 | T6 |
| `cachedPromptSource` | models | 90 | T8 |
| `promptSourceContract`, `memoryPromptSource`, structural types | testing | 100 | T8 |
| `retrying` | tools | 40 | T7 |
| Prompt and usage-detail attributes | otel | 25 | T9 |

**Targets and tripwires**, set by the maintainer, each tripwire at 90 % of the increase and measured by `report-size`. Passing one stops the work for a decision.

| Package | Today | Target | Tripwire | When |
|---|---|---|---|---|
| core | 2,088 | 2,300 (unchanged); M12 adds about 12 | **2,110** | once T2 is closed |
| models | — | **400** | **360** | once T5, T6 and T8 are closed |
| provider-http | 1,529 | 1,550 → **1,650** | **1,640** | once T3 and T4 are closed |
| testing | 1,318 | 1,380 → **1,480** | **1,470** | once T8 is closed |
| otel | 377 | 400 → **450** | **445** | once T9 is closed |
| tools | 166 | 500 (unchanged) | — | — |

T2 holds only the `Usage` lines, so the core tripwire measures them alone; the estimate (12) leaves 10 lines of margin.

### 2. The core gains only the usage detail fields; the prompt port lives in `@lugos/models`

The maintainer's envelope for the core is "the `Usage` fields and the error codes, about 25 lines" (decisions, 3 Dec). The error codes cost the core nothing (fact 4): they are values of `ProviderError`, in provider-http. The core therefore gains **only the `Usage` detail fields**, about 12 lines (section 3). `ReportedUsage` becomes `Partial<Omit<Usage, 'estimated'>>`, so the two types cannot drift.

The prompt source port types live in `@lugos/models`, beside `cachedPromptSource`:

```ts
type PromptRef =
  | { readonly name: string; readonly version?: string; readonly label?: undefined }
  | { readonly name: string; readonly label: string; readonly version?: undefined }

type Prompt = {
  readonly name: string
  readonly version: string // immutable, always concrete
  readonly text: string
  readonly label?: string // the label it was resolved through
}

interface PromptSource {
  get(ref: PromptRef, options?: { readonly signal?: AbortSignal }): Promise<Prompt>
}
```

A missing name, version or label rejects with a `LugosError` coded `prompt_not_found`; no new error class is added. When `options.signal` is aborted, `get` rejects with `signal.reason`, unwrapped.

`@lugos/testing` keeps importing only the core (fact 5). `promptSourceContract` and `memoryPromptSource` are typed with a local structural type of the same shape, not exported under the port's name. A type test checks that `memoryPromptSource(…)` is assignable to `@lugos/models`'s `PromptSource` and back (FR-RES23), so the two shapes cannot drift unnoticed. This departs from ADR 0009's habit of keeping type-only ports in the core, for one port, to stay inside the maintainer's envelope; the alternatives say why.

### 3. Usage detail counts: subsets, unknown when absent, never estimated

`Usage` gains three optional fields:

| Field | Meaning | Subset of |
|---|---|---|
| `cachedInputTokens` | input tokens read from the provider's prompt cache | `inputTokens` |
| `cacheWriteInputTokens` | input tokens written to the provider's prompt cache | `inputTokens` |
| `reasoningTokens` | output tokens the model spent on reasoning | `outputTokens` |

The rules:

- **Totals stay inclusive.** `inputTokens` and `outputTokens` keep their meaning, which matches the conventions' notes [49], [50], [54] to [56]. Budgets read only the totals.
- **Absent means unknown, and 0 means zero.** An adapter sets a field only when its wire reports it.
- **Never estimated.** `charge()` copies a detail count that is a non-negative integer and drops any other. A missing or invalid detail never sets `estimated`, which keeps its meaning: a total was not reported.
- **`addUsage`** sums a field when either side has it, the missing side counting 0, and omits it when neither has it. A sum over calls where only some report a detail is therefore a lower bound; the README says so.
- Serialized run states without the fields resume unchanged, since the fields are optional.

### 4. Usage per wire format

| Wire format | `cachedInputTokens` | `cacheWriteInputTokens` | `reasoningTokens` |
|---|---|---|---|
| Chat Completions | `usage.prompt_tokens_details.cached_tokens` | `usage.prompt_tokens_details.cache_write_tokens` | `usage.completion_tokens_details.reasoning_tokens` |
| Open Responses | `usage.input_tokens_details.cached_tokens` | `usage.input_tokens_details.cache_write_tokens` (amended 2026-12-09) | `usage.output_tokens_details.reasoning_tokens` |
| Messages API | `cache_read_input_tokens` | `cache_creation_input_tokens` | `output_tokens_details.thinking_tokens` of the last `message_delta` |

- A `null` detail object or count gives no field.
- **Amended 2026-12-09** (decisions, 9 Dec, "Maintainer: lugos-t72 reference window", `lugos-29d`): Open Responses' `cache_write_tokens` was first left unread, as outside the pinned 2026-04-24 schema excerpt. Servers send it (every recorded `live-m7` stream holds it, at 0), so it is read as Chat Completions reads it; the `live-m7` replays now report `cacheWriteInputTokens: 0`, and FR-RES0's M13 and M14 evidence list the replay test as amended.
- The Messages API's `input_tokens` excludes cache reads and writes, so `inputTokens` keeps summing the three (ADR 0012, line 84). The two cache counts are then subsets of it, as elsewhere.
- No Chat Completions cassette holds a detail count today, so T3 adds a hand-written one. The Messages reasoning count is confirmed in a stream by the recorded session `live-m8/messages/cache/002`; T3 adds a hand-written cassette of that shape.

Two criteria of earlier milestones asserted the exact usage shape. They are amended, as recorded design decisions, by the M12 specification ("Amended rows of earlier milestones"):

- **FR-OR5** (M7): "`usage` exactly `{ inputTokens, outputTokens }`" becomes "exactly `{ inputTokens, outputTokens, cachedInputTokens, reasoningTokens }`". The pinned schema requires both detail objects, and the cassette `responses-text` gives 12, 4, 3 and 2.
- **FR-MSG6** (M8): "`{ inputTokens: 60, outputTokens: 12 }`, then `inputTokens: 10`" becomes "`{ inputTokens: 60, outputTokens: 12, cachedInputTokens: 30, cacheWriteInputTokens: 20 }`, then `inputTokens: 10` with no cache key".

About 22 provider tests assert the two-count shape; each is updated in T3, under FR-RES0.

AG-UI's `lugos.usage` keeps its two counts.

### 5. Provider error codes

`ProviderErrorCode` gains four members. Each is chosen from what a wire format signals, in this order of precedence, by one pure function shared by HTTP failures and in-stream errors. The function reads the envelope's `code`, its `type` and its `details.error_code` **separately**: `errorFromEnvelope` collapses `code ?? type` into `providerCode` (`errors.ts:66`), and a Messages API spend-limit 429 carries its signal only in `details.error_code`, beside `type: rate_limit_error`. `providerCode` keeps its current value.

| Code | Signal | `retryable` |
|---|---|---|
| `quota_exceeded` | `code` or `type` `insufficient_quota`, or ending in `_spend_limit_exceeded`; or `details.error_code` `enforced_spend_limit_reached` | false |
| `context_overflow` | `code` or `type` `context_length_exceeded`; or a 400 whose message begins `prompt is too long` (case ignored) | false |
| `rate_limited` | status 429; or `code` or `type` `rate_limit_error`, `rate_limit_exceeded` or `too_many_requests` | true |
| `overloaded` | status 529; or `code` or `type` `overloaded_error` or `server_is_overloaded` | true |
| `provider_error` | anything else, as today | `isRetryableStatus(status)`, as today |
| `credentials_unavailable` | unchanged | false |

The rules:

- **Evidence.** Each signal comes from a primary reference, except `context_length_exceeded` and `prompt is too long`, which are observed practice. Both are kept because the cost of missing one is only the old `provider_error`. Open Responses names no code for an overflow, so its 400 stays `provider_error`. A 503 without one of the codes stays `provider_error`: a 503 can mean maintenance, and the cassette `auth-retry-503` keeps its meaning.
- **429 is not always transient.** A quota or spend limit needs the user to act, so `quota_exceeded` wins over `rate_limited` and is never retried.
- **`retryable` now means "a later attempt may succeed".** The transport retries such a failure when it arrives as an HTTP status; an error inside a 200 stream is never retried by the transport, but its `retryable` still tells a fallback that switching is worthwhile (section 7).
- **`x-should-retry: false`** on a failed response sets `retryable` to false, whatever the code, and the transport does not retry it. This maps to the existing field; `ProviderErrorOptions` gains an optional `retryable` that overrides the derived value. The header's `true` value is ignored.
- `status` and `providerCode` stay raw beside the code.
- **A refusal stays a finish reason.** Every wire format reports it on a successful response (`content-filter`), so it is not an error, and no `refused` code is added.
- **A truncated output** (`model_context_window_exceeded`) stays the finish `length`.

### 6. The re-coding is a behaviour change

A 429, a 529 or an overflow that read `provider_error` in 0.9.0 now reads its own code, in `ProviderError.code` and in `run.error.code`. Adding union members is minor (ADR 0013); changing the code a known failure gets is a change of documented behaviour, which the table calls major and `docs/versioning.md` makes a **minor** release before 1.0. The re-coding reaches every caller of the shared `post()` and `errorFromResponse`: model calls, and also `embed` and `transcribe`, whose rejected `ProviderError` gets the same codes. The provider-http changeset says so, lists the re-coded cases for all three and the tests updated under FR-RES0, and tells callers who branched on `provider_error` to branch on `retryable` or the new codes.

### 7. Model combinators

Each combinator is a function returning a `ModelPort`. Its state lives in each `stream()` call, never in the port, which stays shared across runs (ADR 0012, line 63). Each passes `modelPortContract` (FR-RES12).

**`fallbackModel(ports, { shouldFallBack?, onFallBack? })`**

- `ports` is a non-empty list; an empty one throws `LugosConfigError`. `id` is the first port's `id`, so the per-run check (`agent.ts:216-224`) and the traces stay meaningful.
- It switches to the next port only **before the first part is yielded**: when the current port throws before any part, or yields an `error` part as its first part. After any part, `provider-data` included, everything passes through unchanged.
- **Never on abort.** When `request.signal` is aborted, it rejects with `signal.reason`, unwrapped, whatever was thrown, and calls no other port. The signal is checked again just before each next port is called, after `onFallBack`.
- A port that completes with zero parts is not a failure: the empty stream passes through, and the core reports the missing finish.
- **Default predicate: fall back only on `retryable === true`.** It reads the field structurally, because `@lugos/models` cannot import `ProviderError`; any adapter can set it. Transient failures (rate limits, overload, a retryable status) are worth another provider. A permanent one (credentials, an invalid request, an overflow, a quota) would most often fail the same way, or hide a configuration fault, so falling back on it is the caller's choice through `shouldFallBack(error)`. The convention that an error part's `error` may carry `retryable` is written in the `ModelPort` documentation (no code line).
- When the last port fails, its failure surfaces in its own form: an `error` part stays a part, with its `requestSent`, and a throw stays a throw.
- `onFallBack(error, port)` is called at each switch with the port that failed. It is the only way to know which port answered; no event or part is added (fact 2).
- A failed attempt reported no usage, so the run is not charged for it. The README warns that provider-http's own retries run before each fallback, so that callers lower `maxRetries` rather than multiply attempts.
- The decision table of the specification (FR-RES13) is part of this decision.

**`routedModel(choose, { id })`**

- `choose(request)` returns the port for that model call; it receives the whole request, signal included. The policy (by size, tools, tenant, cost) is the caller's.
- `id` is the caller's and required: no chosen port's `id` could stand for all of them.
- A throwing `choose` rejects the stream with its error, before any port is called.

**`cachedModel(port, cache, { key?, onError? })`**

- `cache` is the caller's port: `{ get(key): Promise<readonly ModelStreamPart[] | undefined>; set(key, parts): Promise<void> }`. lugos ships no store and no lifetime.
- **Default key**: the lowercase hex SHA-256 of `JSON.stringify([port.id, request without signal])`. Property order is the core's construction order, so it is stable. A caller `key(request)` replaces it, and decides which fields matter.
- **The key and the budget.** With an output budget, the core writes the remaining allowance into `request.maxOutputTokens` (`budget.ts:20-23`, `transition.ts:384-389`). A hit charges zero, so the next step's allowance differs from the recorded run and its default key misses (FR-RES32 pins this). The README advises a caller key that omits `maxOutputTokens` when replays of whole runs matter; the trade-off is that a reply cut by a smaller allowance is never stored anyway (finish `length`).
- **The key and the tenant.** Provider configuration (base URL, the `body` option, credentials, caller identity) is not in `ModelRequest`, and `port.id` names only `provider:model`. Two tenants whose ports share an `id` and send the same request share a key. The README tells callers to put in their key any scope that changes what the provider answers (tenant, endpoint, body fields), or to give each tenant its own cache.
- **What is stored**: the parts of a stream that ends in `finish` with unified `stop` or `tool-calls`, and whose every `provider-data` part has JSON `data`. An `error` part, a throw, an abort, a missing finish, non-JSON provider data (which the core would refuse, `transition.ts:406`) and the finishes `length`, `content-filter`, `error`, `interrupted` and `other` are never stored. The JSON check is a small pure function in models' domain layer, because the core does not export `isJsonValue`, and exporting it would spend a core line outside the envelope.
- **`set` is not awaited.** The `finish` is yielded at once, and `set` is started when the stream ends with that `finish` as its last part (amended after the M12 judgment: a port that yields parts after its `finish` breaks the protocol, and its prefix is not stored); its rejection goes to `onError`. A remote store's latency must not delay the reply, and a lost write costs only a later miss.
- **A stored entry is checked on read.** An entry that is not an array, does not end in exactly one `finish` with unified `stop` or `tool-calls`, or holds a `provider-data` part whose `data` fails the JSON check, is a miss reported to `onError` with its key. A corrupt store then degrades to the live port instead of replaying a broken reply.
- **A hit** checks `signal` before each part and rejects with `signal.reason` when it is aborted; it replays the stored parts with the `finish` usage replaced by `{ inputTokens: 0, outputTokens: 0 }`. Nothing was spent, so the budget stays honest and the usage is not `estimated`.
- **A cache failure degrades, it does not fail the model call**: a rejecting `get` is a miss, a rejecting `set` is ignored, and both reach `onError`. The cache is an optimisation, and its store is often remote.
- **Caveat**: a replay is not a new sample. With `temperature` above 0 or a `seed`, caching changes behaviour; the README says so. Provider prompt caching is a different thing, reported through `cachedInputTokens`.

**`rateLimited(port, limiter)`**

- `limiter` is the caller's: `{ acquire(request, signal): Promise<void | (() => void)>; record?(usage, request): void }`.
- `acquire` settles before the port is called. When it rejects, the stream rejects with its error and the port is not called; on abort it must reject with `signal.reason`. When it resolves after an abort, `release` is called and the stream rejects with `signal.reason`.
- The `release` that `acquire` may return is called exactly once, when the stream ends in any way, including an early `break` by the consumer, **or on the signal's `abort` event**, whichever comes first. The abort listener is needed because a generator suspended in `await inner.next()` cannot run its `finally` until the inner port settles, and the shell calls `parts.return()` without awaiting it (`loop.ts:186`): a port that ignores its signal would otherwise hold the slot forever. The listener is removed when the stream ends. It serves concurrency limits. The README warns that releasing on abort may undercount: a port that ignores its signal may still have a request in flight after its slot is freed.
- `record` receives a `finish` part's usage, when it has one, before that part is yielded. It lets a token bucket reconcile its estimate.
- lugos sets no rate, bucket, estimate or wait policy.

### 8. The prompt source: port, contract, memory adapter and cache

**Port** (section 2), in `@lugos/models`. `version` and `label` are exclusive; with neither, the source decides what the name resolves to, and lugos has no default label. The resolved prompt always carries a concrete immutable `version`, which is what traces record. lugos renders nothing into the text.

**`memoryPromptSource(prompts)`** in `@lugos/testing` takes `{ name, version, text, labels? }` entries. A bare name resolves to the last entry listed for it.

**`promptSourceContract(make)`** in `@lugos/testing`, typed structurally (section 2), receives the fixture entries and returns `ContractCase[]`. Its cases:

1. a name and version give that entry, with its text unmodified (spaces, braces and non-ASCII text kept), and no `label`;
2. a name and label give the version the label points to, with `label` set;
3. a bare name gives a concrete version, and fetching that version gives the same text;
4. an unknown name, an unknown version and an unknown label each reject with a `LugosError` coded `prompt_not_found`; an unknown label never falls back to another version;
5. a reference with both `version` and `label` rejects with a `LugosError` coded `config_invalid`;
6. two fetches of one version are deep-equal and JSON-safe;
7. a fetch with an aborted `signal` rejects with `signal.reason`, unwrapped.

**`cachedPromptSource(source, { maxAgeMs, clock, fallback?, onError? })`** in `@lugos/models`:

- **Versions are cached forever**, since they are immutable.
- **Labels and bare names are cached for `maxAgeMs`**, measured with the caller's `clock`. Once stale, the cached prompt is returned at once and one revalidation starts (`stale-while-revalidate`). lugos starts no timer: a revalidation begins only inside a `get`.
- **Single flight.** Concurrent fetches of one key share one source call, and a stale fetch during a revalidation starts no second one.
- **Signals.** Every fetch checks `signal.aborted` first, a hit included (as `cachedModel` does), so contract case 7 holds on a warm cache. The shared source call of a miss receives **no** signal: each caller races its own signal against the shared promise. An aborted caller rejects alone with its `signal.reason`; the shared call continues, and its result is cached for the others and the next fetch. One caller's abort therefore never reaches another, and an abandoned miss still warms the cache. A revalidation passes no signal either, since no caller waits for it. The `signal` of `PromptSource.get` is for adapters a caller uses directly; the wrapper's source calls are shared and so cannot carry one caller's signal.
- **Failures are never cached.** A failed revalidation keeps the stale entry (`stale-if-error`) and reaches `onError`. A failed miss rejects.
- **`fallback(ref)`** may return a caller-bundled prompt when a miss fails. It applies only to failures other than `prompt_not_found` and `config_invalid`, since a missing prompt is an answer, not an outage, and never when the caller's signal is aborted: the fetch then rejects with `signal.reason`. Its prompt is returned unmodified, carries its own version so that traces never claim the registry's, and is not cached.
- `maxAgeMs` must be a finite number ≥ 0, or `cachedPromptSource` throws `LugosConfigError`; a reference with both `version` and `label` rejects with it.
- **Growth is not bounded, by choice.** The cache holds one entry per distinct reference fetched. References come from the application's code (a handful of names, versions and labels), so the count is bounded by the application. A `maxEntries` option would need an eviction policy, which is the caller's. The README says so, and warns never to build a reference from user input.
- The wrapper passes the same contract as its source.

An application reads a prompt once and builds its agent from it: `defineAgent({ instructions: prompt.text, … })`. Per-run instructions are not added; they belong to M13's request-transform hook if a consumer needs them. A prompt source must hold only the application's own trusted text, since it becomes the system message; the README says so.

### 9. Tool retries: `retrying(tool, policy)` in `@lugos/tools`

- **Only an idempotent tool is retried.** When `tool.idempotent !== true`, `retrying` returns the tool itself, so a non-idempotent tool cannot be retried by construction (FR-RES20). A `read` tool that may be retried declares `idempotent: true`; the declaration is the tool author's.
- **The same key.** Each attempt calls `execute(input, ctx)` with the very same `ctx`, so the same `idempotencyKey`, inside the journal entry a durable run already began (fact 6). No core line is needed.
- **What is retried**: a throw, and the tool errors `tool_failed` and `tool_timeout`. Never `input_invalid`, `output_invalid` or `denied`, which another attempt cannot change. A value and a `toolElicitation` are returned at once.
- **Policy** `{ maxRetries, delayMs(attempt), sleep? }`. `maxRetries` is an integer ≥ 0, or `LugosConfigError`. `delayMs` receives 1 for the first retry. `sleep(ms, signal)` defaults to a timer that rejects with `signal.reason` on abort, as provider-http's does; it starts only when a retry happens, never on import. Jitter is the caller's, inside `delayMs`, because tools read no randomness.
- **Abort.** When `ctx.signal` is aborted after a failure, the last outcome is returned or thrown with no further attempt; a sleep that rejects with `signal.reason` propagates it.
- After the last attempt, its outcome is returned or thrown as is.
- The wrapped tool keeps every other field of the tool (a plain object, as `defineTool` makes). The README advises retrying at one layer only: a tool calling an HTTP client that retries should not be wrapped too.
- **Two caveats in the README.** A retried `tool_timeout` may overlap the attempt that timed out, which keeps running after `defineTool` returns (`define-tool.ts:72-75`); this is safe only when the service deduplicates by the idempotency key. And a long `delayMs` keeps a durable run's lease held while it sleeps, so delays must stay well inside the lease.

### 10. Traces

- **`TraceOptions.prompt?: { name, version }`.** When set, every `chat` span carries `gen_ai.prompt.name` and `gen_ai.prompt.version`. The agent and tool spans do not, as `v0.1.0` lists them on the inference span only. The conventions fixture turns rows 82 and 83 from `omitted` to `set`. A label has no attribute in the conventions, and none is invented under `gen_ai.*`. No core line: the option belongs to the traced agent, which already takes per-agent caller identity.
- **Usage details.** A `chat` span carries `gen_ai.usage.cache_read.input_tokens`, `gen_ai.usage.cache_write.input_tokens` and `gen_ai.usage.reasoning.output_tokens` from the call's `usage` event, each only when present and non-zero, as the conventions recommend. The agent span keeps the two totals, the only usage attributes `v0.1.0` lists for it.
- The conventions fixture lists required and conditionally required attributes only. The three detail attributes are recommended, so their names and lines (`client-inference.md:106`, `:107`, `:113`) go in a separate constant in the test support files, as the evaluation event's did in M11, instead of widening the fixture.

### 11. Documentation, counts and tests

- A new package changes every count and list of packages: `examples/guides.test.ts:33`, `scripts/test/usage-docs.test.ts:17`, `scripts/test/pack.test.ts:86`, `scripts/test/release-config.test.ts:17`, `scripts/test/release-version.test.ts:92`, `scripts/test/licences.test.ts:133`, `scripts/test/pack/smoke.test.ts:39`, `docs/releasing.md:5` and `:50`, and `docs/versioning.md:7` go from 13 to 14; the root README's status line (line 7) and its package table gain `@lugos/models`; `scripts/test/size.test.ts` follows the new targets. These follow this ADR; they are not gates edited to turn green. FR-GD1 (M9) and its deliverable D-2 are amended from 13 to 14 guides.
- The property test of FR-RES20 is a seeded loop over 200 generated cases with `seededRandom` from `@lugos/testing`, since no property-testing library is a dependency and none is added.
- Each capability's first test is observed red at `5769429` and recorded in the task notes (FR-RES31).

## Alternatives rejected

- **The combinators in the core.** About 250 runtime lines, which M13 and M14 need, for code that decides nothing in `transition()`.
- **The combinators in provider-http.** It is full and vendor-facing, and the combinators work over any port, including a caller's own adapter.
- **Chosen: the prompt types in `@lugos/models`, the testing helpers typed structurally** (section 2). It keeps the core within the maintainer's envelope and adds no graph edge; the cost is one port declared outside the core and a shape written twice, kept in step by a type test.
- **The prompt types in the core** (about 12 more lines, the ADR 0009 habit for type-only ports). Rejected: the maintainer's envelope for the core is the `Usage` fields only (decisions, 3 Dec), and with the `Usage` lines it would have left no margin under the 2,110 tripwire.
- **The prompt types in `@lugos/models`, with an edge from testing to it.** It would make the test helpers depend on a runtime package, for a shape a type test keeps in step.
- **Fallback after the first part, by buffering whole replies.** It would end live text streaming and still could not withdraw provider data.
- **Fallback on any error by default.** It would hide configuration faults behind a second provider and double the cost of invalid requests.
- **Fallback on a refusal.** A refusal is a finish after the reply began, and choosing another model for it is a content policy; a caller can build it on `routedModel`.
- **Charging a cache hit its stored usage.** The budget would count tokens nobody spent.
- **A built-in token bucket or default jitter.** They are policies, they need a clock or randomness the packages may not read, and a limiter would start timers.
- **Retrying tools by effect** (`read` always retried). A `read` tool can still have costs or rate limits; the author's `idempotent` declaration is the one signal lugos already defines for "safe to run again".
- **A `refused` error code.** No wire format reports a refusal as an error.
- **Classifying a bare 503 as `overloaded`.** It also means maintenance, and would re-code an existing cassette for no evidence.
- **A `maxEntries` bound on the prompt cache.** Its eviction policy would be the caller's, and references come from application code, so growth is already bounded.
- **Awaiting the cache `set` before the `finish`.** It would put the store's latency on every miss.
- **A property-testing dependency.** A seeded loop gives the same evidence with no new licence or package.

## Consequences

- `dependency-graph.json` gains the `@lugos/models` entry of section 1.
- `scripts/lib/size.ts` (`SIZE_TARGETS`) gains `models: 400` and reads `'provider-http': 1650`, `testing: 1480`, `otel: 450`; `scripts/test/size.test.ts` follows. `design.md`'s package table gains the models row and updates the provider-http (it reads 1,500 today, behind `size.ts`), testing and otel rows.
- New package files: `package.json` (exports, `files` with both licence files), `README.md`, `LICENSE`, `LICENSE.fr`, `tsconfig*.json`, `api/models.d.ts`, its SBOM, `test/usage/` and `docs/guides/models.md` with the five sections. The package joins the fixed version group.
- API snapshots grow: `api/core.d.ts` (the `Usage` fields, `ReportedUsage` derived), `api/models.d.ts` (the combinators, the prompt types and `cachedPromptSource`), `api/provider-http.d.ts` (four codes, the `retryable` option), `api/tools.d.ts` (`retrying`, its policy type), `api/testing.d.ts` (`promptSourceContract`, `memoryPromptSource`), `api/otel.d.ts` (`prompt`).
- Changesets: minor for provider-http (the behaviour change of section 6, for model calls, `embed` and `transcribe`), and the levels `docs/versioning.md` gives for the additions.
- `docs/standards.md`: the OpenTelemetry row adds the prompt and usage-detail attributes; the Open Responses row moves "cached and reasoning token counts" from not covered to covered; the Chat Completions and Messages API rows add the detail counts and the error codes.
- The glossary gains *prompt source*, *prompt version*, *prompt label*, *fallback*, *routing*, *response cache*, *rate limiter*, *tool retry*, *cached input tokens*, *cache-write input tokens* and *reasoning tokens*, and the *Usage* row names the detail counts.
- The READMEs of core, models, tools, testing, provider-http and otel document their additions and the caveats above: response caching and sampling, the cache key with budgets and tenants, the fallback and retry layers, overlapping timed-out attempts and leases, a lower-bound sum of detail counts, an unbounded prompt cache, trusted prompt text.

# ADR 0005 — Provider authentication modes

- **Status:** Accepted by the agent under the delegation on 2026-11-30 at 01:15, after two independent reviews (proposed the same day)
- **Decider:** the agent, under the delegation of 2026-11-29 (19:33), after an independent review. The requirement comes from the maintainer (2026-11-30, 00:26): lugos must support several ways to authenticate, a personal API key (or none) and an application API key.
- **Sources:**
  - [ADR 0002](0002-core-runtime-and-provider-contract.md), section 8;
  - the M2 authentication research of 2026-11-30, covering the credential options of widely used TypeScript LLM clients and the Scaleway Generative APIs documentation (Bearer authentication only);
  - Beads bug `lugos-4u0`.

## Context

ADR 0002 gave the provider a single option, `apiKey: () => string`, read at every request and always sent as `Authorization: Bearer`. It covers one application key well. Five other cases are not covered:

- **(b) a personal key per end user.** An agent is defined once but runs on behalf of different users, so the key has to vary per run;
- **(c) no authentication**, for local servers or a gateway trusted by network position;
- **(d) short-lived tokens fetched asynchronously** (OAuth2 client credentials, cloud IAM);
- **(e) other header schemes** (`api-key`, `x-api-key`);
- **(f) extra headers per tenant or project.**

There is also a defect: a throwing `apiKey()` is retried as a network error.

## Decisions

### 1. Provider credential options

```ts
type Resolvable<T> = (options: { signal: AbortSignal }) => T | Promise<T>
openAICompatible({
  baseURL,
  apiKey?: Resolvable<string>,                                   // sent as Authorization: Bearer <key>
  headers?: Readonly<Record<string, string>> | Resolvable<Readonly<Record<string, string>>>,
  fetch?, maxRetries?, sleep?, random?, name?,
})
provider.chat(modelId, { apiKey?, headers? })          // per-model overrides; same for embedding() and transcription()
```

- **Application key:** `apiKey` reads it from the caller's secret store, synchronously or asynchronously. It is resolved **at every attempt**, retries included, so rotated or short-lived tokens are picked up.
- **No authentication:** without `apiKey` and without an `authorization` header, the request carries no `Authorization` header.
- **Other schemes and tenant headers:** `headers`, static or resolved at every attempt, is applied after `apiKey`, so a caller can send `api-key: …` instead.
- **Precedence.** Headers are merged in a `Headers` object, so names are case-insensitive. The order is:
  1. provider `apiKey`;
  2. provider `headers`;
  3. per-model `apiKey`;
  4. per-model `headers`.

  A later source wins. The adapter sets `content-type` and `accept` last, so callers cannot break the wire format.
- **Abort.** The credential callbacks receive `{ signal }`, and their resolution races the request's signal, so the `ModelPort` abort contract still holds while a token is being fetched.
- **Request signing** (for example SigV4 or mTLS) stays possible through the existing `fetch` option. No new API is needed.
- **No caching and no refresh logic.** Caching or refreshing a token is the caller's mechanism inside its callback: lugos provides mechanisms, not policies.

### 2. Personal keys: a per-run model

- **`RunOptions.model?: ModelPort`** replaces the agent's model for that run. It must have the same `id`, so ~~prices and~~ budget checks and a caller's policies keyed by model id still apply (prices removed by the [ADR 0002, amendment of 2026-11-30](0002-core-runtime-and-provider-contract.md#amendment-2026-11-30-budget-reduced-to-a-mechanism)); a different `id` throws `LugosConfigError`.
- **Usage:**

  ```ts
  agent.run(input, { model: provider.chat('m', { apiKey: () => vault.keyOf(userId) }) })
  ```

- **Why this design:** the credential lives only in the caller's closure. The core never sees it, so it cannot reach events, `RunResult`, `SerializedRunState` or logs: the leak is impossible by construction.
  - A resume in another process must supply `model` again, so a resumed run never inherits a key.
  - Putting the credential in `ModelRequest` was rejected, because requests are built by the pure state machine and measured with `JSON.stringify`.
  - Ambient async context was rejected, because it is not Web-standard and it is a hidden channel.
- **Retrieval with personal keys:** the caller builds a retriever per run from a per-user `EmbeddingPort`. Construction does no I/O, so this is cheap.

### 3. Credential failures are not transient

- **Before any request is sent**, credentials are resolved once per attempt, outside the network error handling.
- **When resolution fails** (the callback throws or rejects, or `apiKey` returns an empty or non-string value), the result is a `ProviderError` with code `credentials_unavailable` and `retryable: false`, carrying the original as `cause`. No request is sent and nothing sleeps.
  - The run ends with `run.error`: adapter failures are values.
  - The model call is **not charged**: the provider's `error` part carries `requestSent: false` (ADR 0004, section 4), because no request was sent. The worst-case charge of 2026-11-29 (23:45) applies to model calls that failed after being sent, including a credential failure on a retry after a sent attempt.
  - The message never contains a header value.
- **401 and 403** stay non-retryable (ADR 0002).
- **`ProviderError` codes** are now `provider_error` and `credentials_unavailable`. This amends the agent decision of 2026-11-29 (23:00).

### 4. Redaction

- `recordReplay` redacts `authorization`, `api-key`, `x-api-key` and any header the caller lists, in both recorded requests and responses.
- The cassette scan keeps checking for key-like values.

## Consequences

- **Public API changes** (README and changeset in the same change):
  - `apiKey` becomes optional and may be asynchronous;
  - `headers` may be resolved per attempt;
  - per-model overrides;
  - `RunOptions.model`;
  - the new error code.
- **The glossary gains *credential*:** a secret or token that authenticates a model call, supplied only by the caller.
- **Fixes `lugos-4u0`.**

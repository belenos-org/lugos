# Usage registry: `@lugos/provider-http` (M10, D-1)

Writer: T3, task lugos-aj9.3. Baseline report: [provider-http.baseline.json](provider-http.baseline.json) (T2, on the suite before this change). Final report: [provider-http.writer.json](provider-http.writer.json). Catalogue: [scripts/faults/provider-http.json](../../../scripts/faults/provider-http.json), unchanged.

## Summary

| | Before | After |
|---|---|---|
| Test files (`*.test.ts`) | 19 (11 `acceptance/`, 2 `endpoints/`, 6 `unit/`) | 26 (13 `usage/`, 11 `acceptance/`, 2 `endpoints/`) |
| Tests (`bun test packages/provider-http/test`) | 153 | 139 (68 usage, 71 kept); 135 (64 usage) before the T4 answer |
| Tests importing internal modules (`src/mapping`, `src/transport`) | 4 files, 62 tests | 0 |
| Faults caught / 45 | 45 (0 survived) | 45 (0 survived), each also caught by at least one usage test alone |
| Exports of `.` used / excluded / missing | — | 14 / 1 / 0 |

FR-USE4: every fault caught in the baseline is caught in the final report; none survives. `check-criteria` is green: every criterion ID the old tests carried is still carried by a test of the same name, all in the kept `acceptance/` and `endpoints/` files.

**How the usage tests reach an endpoint.** Each usage test passes an in-memory endpoint as the `fetch` option, a function with the shape of `fetch` that answers in the wire format, as the guide does. It cannot read the repository's cassettes: the `pack` stage copies only the `test/usage/*.ts` files into the scratch install (FR-USE6), and several hand-written cassettes name vendor models. The `fetch` option is the adapter's own seam, so this stubs nothing lugos does not own; `globalThis.fetch` is never assigned (the one test without `fetch` installs a scoped `denyNetwork`).

## User tasks → exports → guide → usage test

All files are in [`packages/provider-http/test/usage/`](../../../typescript/packages/provider-http/test/usage/). Guide: [docs/guides/provider-http.md](../../guides/provider-http.md). Reference: the [package README](../../../typescript/packages/provider-http/README.md).

| User task | Exports | Guide or README section | Usage test |
|---|---|---|---|
| Connect an agent to a chat endpoint, with a key read at each request | `httpProvider`, `Fetch` | Guide: A complete program; Failure cases (401) | `connect-an-agent-to-a-chat-endpoint.test.ts` |
| Know what a chat model call sends (roles, tools, tool choice, JSON format, token field) | `httpProvider`, `Fetch`, `MaxTokensField` | README: Behaviour of `chat` | `send-a-conversation-to-a-chat-endpoint.test.ts` |
| Read what a chat model call yields (text, tool-call fragments, finish reasons, usage, errors in the stream) | `httpProvider`, `Fetch`, `ProviderError` | README: Behaviour of `chat` | `read-a-streamed-chat-reply.test.ts` |
| Handle endpoint failures and tune the retries | `httpProvider`, `Fetch`, `ProviderError` | Guide: Failure cases | `handle-endpoint-failures-and-retries.test.ts` |
| Cancel a model call (mid-stream, before it starts, during a retry wait, through an agent) | `httpProvider`, `Fetch` | README: Behaviour of `chat` | `cancel-a-model-call.test.ts` |
| Supply credentials: a token per attempt, header schemes, none; what a broken credential does | `httpProvider`, `Fetch`, `ProviderError`, `CredentialOptions`, `Resolvable` | Guide: The steps 1, Failure cases; README: Authentication | `supply-credentials-at-each-request.test.ts` |
| Give each end user their own key or identity in a shared agent | `httpProvider`, `Fetch`, `ModelOptions` | Guide: A key per user; README: Body fields and caller identity | `run-with-a-key-per-user.test.ts` |
| Add body fields to model calls; what is reserved | `httpProvider`, `Fetch`, `BodyOption`, `JsonObject`, `ProviderError` | README: Body fields and caller identity | `add-body-fields-to-model-calls.test.ts` |
| Point the provider at an endpoint (query, name, ids, broken configuration) | `httpProvider`, `Fetch`, `HttpProvider`, `HttpProviderConfig` | Guide: The steps 2, 3; README: Bring your own endpoint | `configure-the-provider.test.ts` |
| Run an agent on an Open Responses endpoint, keeping reasoning across a tool loop | `httpProvider`, `Fetch`, `ProviderError`, `ResponsesOptions` | Guide: The steps 6; README: Behaviour of `responses` | `connect-an-open-responses-endpoint.test.ts` |
| Run an agent on a Messages API endpoint, keeping thinking blocks across a tool loop | `httpProvider`, `Fetch`, `ProviderError`, `MessagesOptions` | Guide: The steps 6; README: Behaviour of `messages` | `connect-a-messages-endpoint.test.ts` |
| Embed texts | `httpProvider`, `Fetch`, `ProviderError` | README: Example; Behaviour of `embedding` | `embed-texts.test.ts` |
| Transcribe audio | `httpProvider`, `Fetch`, `ProviderError` | README: Example; Behaviour of `transcription` | `transcribe-audio.test.ts` |
| Tell why a model call failed (context overflow, rate limit, quota, overload) and whether to retry it (added in M12 T4) | `httpProvider`, `Fetch`, `ProviderError` | Guide: Failure cases; README: Error codes | `branch-on-why-a-model-call-failed.test.ts` |
| Use a provider's prompt cache through `body`: the Messages API's `cache_control`, a `prompt_cache_key` per tenant (added in M13 T10) | `httpProvider`, `Fetch`, `JsonObject` | Guide: Use a provider's prompt cache; README: Cache hints | `use-a-provider-prompt-cache.test.ts` |

**Exclusions** ([`exclusions.json`](../../../typescript/packages/provider-http/test/usage/exclusions.json)): `ProviderErrorOptions`, the constructor options of `ProviderError`, which only the adapter builds.

## Pre-existing tests and their decisions

Fault ids are those of the catalogue. "Now caught by" names the final usage tests that fail under the fault (see `provider-http.writer.json`); the kept acceptance tests catch most of them too.

### Files

| Old file | Cases | Decision | Reason | Faults it caught in the baseline | Now caught by |
|---|---|---|---|---|---|
| `unit/mapping.test.ts` | chatBody ×6 (roles, unset options, tool choice ×4); readEvent/endOfStream ×12 (empty delta and `[DONE]`, finish reasons ×7, finish without `[DONE]`, unfinished tool call, fragments without index, errors in the stream); errorFromResponse ×11 (envelopes, retryable status ×10); retryDelay ×2 | **deleted**, rewritten through the public model call | imported `src/mapping`; every case is observable as the body sent or the parts yielded | chat-eof-not-interrupted, chat-include-usage-dropped, chat-tool-arguments-not-joined, legacy-envelope-ignored, retry-after-ignored, retry-on-any-4xx | `send-a-conversation…` (roles, unset options, tool choice), `read-a-streamed-chat-reply` (all stream cases), `handle-endpoint-failures-and-retries` (envelopes, the status table, every Retry-After and backoff case, the 8 s cap since the T4 answer: before it, the cap was not carried, see C1) |
| `unit/media.test.ts` | embeddingBody; embeddingResponseOf ×7; transcriptionForm ×10 (form ×2, file names ×8); transcriptionResponseOf ×5 | **deleted**, rewritten through `embed` and `transcribe` | imported `src/mapping`; each case is the request sent or the result returned | embedding-dimensions-dropped, embedding-index-ignored, transcription-language-not-sent, transcription-segments-dropped | `embed-texts` (order, dimensions, missing usage and index, the five malformed responses), `transcribe-audio` (form, the eight file names, segments, the three malformed responses) |
| `unit/credentials.test.ts` | failure on a retry after a sent attempt; no header value in the message; embed credential failure; per-model credentials on embedding and transcription; wrong credential types | **deleted**, merged | public API already, no criterion ID; same tasks as the usage pages | api-key-empty-accepted, api-key-sent-without-bearer, credentials-error-retryable, credentials-failure-marked-sent, credentials-failure-wrong-code, embedding-dimensions-dropped, model-credentials-lose-to-provider | `supply-credentials-at-each-request` (first, second and fifth cases), `embed-texts` and `transcribe-audio` (third and fourth) |
| `unit/transport.test.ts` | ids after the name; invalid configuration ×4; key not a function, empty model id; caller headers override; network error retried, status 0; abort mid-stream; `abortableSleep` ×2 | **deleted**, merged | imported `src/transport/http.ts` for `abortableSleep`, which is the default `sleep` and is observable through a retry wait | abort-mid-stream-keeps-yielding, chat-include-usage-dropped, fetch-read-at-construction, headers-later-source-loses, max-retries-off-by-one | `configure-the-provider` (ids, configuration), `supply-credentials…` (types, header order), `handle-endpoint-failures-and-retries` (network error), `cancel-a-model-call` (abort mid-stream; the default sleep resolving with Retry-After 0 and rejecting when aborted during the wait) |
| `unit/responses-request.test.ts` | FR-OR13 (reasoning `content` sent back only with `reasoningText`) | **deleted**, merged | imported `src/mapping`; FR-OR13 stays carried by its two tests in `acceptance/responses.test.ts`; the case is shown through the model in the usage test | — (no fault in the catalogue targets it) | `connect-an-open-responses-endpoint` (reasoningText case) |
| `unit/responses-stream.test.ts` | empty item ids; done item without arguments; output index order | **rewritten** into one usage case | regression tests of the M7 judge's F1 and F2 (G-2): kept as a public-API case, the same three event sequences | — (no fault in the catalogue targets them) | `connect-an-open-responses-endpoint` (function calls case) |
| `acceptance/auth.test.ts` | FR-AU1 to FR-AU5 | **kept** | carry criterion IDs; FR-AU5 also checks resume and serialized state | (see baseline) | itself |
| `acceptance/chat.test.ts` | FR-P1 to FR-P6, FR-RV3 | **kept** | carry criterion IDs over the hand-written cassettes | (see baseline) | itself |
| `acceptance/contract.test.ts` | FR-A4 contract cases | **kept** | contract suite of `@lugos/testing` (G-2) | chat-include-usage-dropped | itself |
| `acceptance/endpoint.test.ts` | FR-EP1, FR-ID1, FR-ID2, FR-PD3 kept; four cases without ID deleted (below) | **kept**, four cases merged | criterion IDs | (see baseline) | itself |
| `acceptance/embedding.test.ts` | FR-P7 kept; one case deleted (below) | **kept**, one case merged | criterion ID | (see baseline) | itself |
| `acceptance/transcription.test.ts` | FR-P8 and the Blob case kept; one case deleted (below) | **kept**, one case merged | criterion ID; the Blob case is the only reader of `cassettes/transcription-text/`, which [docs/standards.md](../../standards.md) cites as evidence for the transcription format | (see baseline) | itself |
| `acceptance/messages.test.ts` | FR-MSG1 to FR-MSG8, FR-PD3, FR-ID2 and the contract cases kept; two cases deleted (below) | **kept**, two cases merged | criterion IDs, contract suite | (see baseline) | itself |
| `acceptance/responses.test.ts` | FR-OR1, FR-OR3 to FR-OR13 and the contract cases | **kept** | criterion IDs, contract suite | (see baseline) | itself |
| `acceptance/responses-schema.test.ts` | FR-OR2 | **kept** | standards conformance: the cassettes against the pinned Open Responses schema (G-2) | — | itself |
| `acceptance/live-replay.test.ts` (moved to `conformance/` in T5) | live chat tool loop; FR-P1, FR-P3, FR-P7, FR-P8 on live cassettes | **kept** | recorded exchanges with a real endpoint: the only check that the mapping matches a server's actual output | (see baseline) | itself |
| `acceptance/responses-live-replay.test.ts` (moved to `conformance/` in T5) | five cases of the M7 Q1 live session | **kept** | recorded real-server behaviour the README cites | (see baseline) | itself |
| `endpoints/credentials.test.ts`, `endpoints/caller-identity.test.ts` | FR-EP2, FR-ID3 | **kept** | criterion IDs | api-key-sent-without-bearer | itself |

### Cases deleted from kept files

| File | Case | Faults it caught in the baseline | Now caught by |
|---|---|---|---|
| `acceptance/embedding.test.ts` | rejects with a ProviderError on an error status, and with the reason on an abort | retry-on-any-4xx | `embed-texts` (last case); also `handle-endpoint-failures-and-retries` |
| `acceptance/transcription.test.ts` | rejects with a ProviderError on an error status, and with the reason on an abort | retry-on-any-4xx | `transcribe-audio` (last case) |
| `acceptance/endpoint.test.ts` | resolves a body callback at every attempt, and one that throws gives credentials_unavailable | credentials-failure-wrong-code | `add-body-fields-to-model-calls` (first two cases) |
| `acceptance/endpoint.test.ts` | a field reserved by one format only is free in the other | — | `add-body-fields-to-model-calls` (fourth case) |
| `acceptance/endpoint.test.ts` | refuses a body that is neither an object nor a function | — | `add-body-fields-to-model-calls` (third case) |
| `acceptance/endpoint.test.ts` | a provider named otherwise does not send p's provider data back | provider-data-of-other-source-sent | `connect-an-open-responses-endpoint` (provider data case) |
| `acceptance/messages.test.ts` | maps the tool choices auto, none and required, and keeps maxTokens when the request's limit is larger | messages-max-tokens-ignores-budget, messages-required-not-any (alone) | `connect-a-messages-endpoint` (second case) |
| `acceptance/messages.test.ts` | a body field outside the reserved list, such as metadata.user_id, is sent | — | `add-body-fields-to-model-calls` (fourth case) |

## Counts

| | Before | After |
|---|---|---|
| `unit/` | 74 tests, 6 files | 0 |
| `acceptance/` | 77 tests, 11 files | 69 tests, 11 files |
| `endpoints/` | 2 tests, 2 files | 2 tests, 2 files |
| `usage/` | — | 68 tests, 13 files |
| Total | 153 | 139 |

## Faults

- Baseline: 45 caught, 0 survived. Final: 45 caught, 0 survived, 0 build errors. No baseline-caught fault survives.
- Every fault is caught by at least one usage test on its own (the final report lists the usage test names among the failures of each fault).
- No survivor to dispose of. No catalogue entry looks wrong.
- **The challenger's 14 faults** ([provider-http.challenge.md](provider-http.challenge.md)): 9 caught and 5 survived on the suite before the T4 answer; after it, 14 caught, each by a usage test. `ch-retry-backoff-uncapped` (the 8 s cap) is proposed for the catalogue, since the deletion of `unit/mapping.test.ts` had let it through unseen by FR-USE4.
- **Coverage of `packages/provider-http/src` by the usage tests alone** (Vitest on Node 22, `@lugos/*` aliased to `src/`): 97.39 % of lines, 90 % of branches, 95.29 % of statements, 98.69 % of functions. The package has no coverage threshold (it is not in `COVERED`).
- Behaviours the old unit tests guarded that no fault in the catalogue targets, now guarded by usage tests: the finish-reason table of chat, the file name of each audio media type, the five malformed embeddings responses, the three malformed transcripts, the Retry-After forms and the jitter bound, the M7 F1/F2 Open Responses sequences, and FR-OR13's `content` round trip.

## Open points

- **Two hand-written cassettes are no longer read by any test:** `test/cassettes/embeddings-error-401` and `transcription-error-400`. Their only readers were the two merged "rejects with a ProviderError" cases above. Cassettes are not edited by this task (package rules), so they stay; deleting them is proposed to the coordinator. *Deleted on 3 Dec (`lugos-5f9`), with `transcription-text`: hand-written fixtures that nothing reads.*
- **Standards evidence.** [docs/standards.md](../../standards.md), row "Server-sent events", cited `unit/responses-stream.test.ts`, now deleted; it now cites `acceptance/responses.test.ts` and `usage/read-a-streamed-chat-reply.test.ts`, which read the same streams through the public model.
- **A multipart detail of Bun.** Bun's `Request.formData()` reads a part sent as `audio/wav` back as `audio/x-wav`; the usage test therefore checks the media type on the bytes sent (`Content-Type: audio/wav` in the part), which is what the endpoint reads. Not a lugos defect.
- **No defect found in `src/`.**

## T5 minimality (FR-USE5, lugos-aj9.5)

On main `8efc6c3`, the minimality report flagged 33 tests of this package (26 usage, 7 acceptance) that caught no fault alone, covered no export alone and had no recorded reason. After this round, `bun scripts/minimality.ts docs/context/usage/provider-http.final.json` flags none. Final report: [provider-http.final.json](provider-http.final.json). It holds 75 faults, all caught: the 59 of main (45 from the catalogue, 14 from the challenger) and 16 new `min-` faults, each caught by its test alone.

| Flagged test | Decision |
|---|---|
| `live-replay.test.ts` (the live chat tool loop) and the five cases of `responses-live-replay.test.ts` | **Moved** to `test/conformance/`. They replay exchanges recorded from a real server, the "recorded cassettes" evidence that `docs/standards.md` cites. `docs/standards.md` and the README cite the new paths. |
| `acceptance/transcription.test.ts`, Blob case | **Deleted**, merged into the Blob case of `usage/transcribe-audio`. `docs/standards.md` row 28 now cites that usage test instead of `cassettes/transcription-text/`, which no test reads any more (the third orphan cassette, a T5 matter). |
| `cancel-a-model-call`: mid-stream, already aborted, agent run | **Merged** into the default-sleep case. The file now holds one test covering the four places an abort can land; that test alone catches `ch-abortable-sleep-ignores-abort`. |
| `connect-an-agent-to-a-chat-endpoint`: the 401 case | **Merged** into the main case. Fault added: `min-provider-error-name`. |
| `embed-texts`: main case | Model-key case **merged** into it. Its usage data now reports `total_tokens` different from `prompt_tokens`. Fault added: `min-embedding-usage-total-tokens`. |
| `embed-texts`: no dimension | Fault added: `min-embedding-usage-invented`. |
| `embed-texts`: errors, abort, credentials | **Merged** into the malformed-response case. |
| `handle-endpoint-failures-and-retries`: 429 | **Merged** into the Retry-After forms case. Fault added: `min-retry-after-over-60s-honoured`. |
| `handle-endpoint-failures-and-retries`: 503 with maxRetries 2 | **Merged** into the 8 s cap case (`retry-backoff-uncapped`). |
| `handle-endpoint-failures-and-retries`: status table | Fault added: `min-409-not-retried`. |
| `handle-endpoint-failures-and-retries`: legacy envelope and plain body | Fault added: `min-plain-body-message`. |
| `handle-endpoint-failures-and-retries`: network error | Fault added: `min-network-error-status`. |
| `read-a-streamed-chat-reply`: inline usage | Final-chunk case **merged** into it. Fault added: `min-chat-empty-delta-emitted`. |
| `read-a-streamed-chat-reply`: fragments without index | Fault added: `min-chat-new-id-continues-last`. |
| `read-a-streamed-chat-reply`: finish reasons | Fault added: `min-chat-function-call-not-tool-calls`. |
| `read-a-streamed-chat-reply`: stream cut | Fault added: `min-chat-done-without-finish-stop`. |
| `read-a-streamed-chat-reply`: errors in a 200 stream | Fault added: `min-chat-envelope-in-stream-ignored`. |
| `transcribe-audio`: main case | x-api-key case **merged** into it. Fault added: `min-transcription-caller-content-type-kept`. |
| `transcribe-audio`: Blob | Fault added: `min-transcription-segments-invented`. |
| `transcribe-audio`: media types | Fault added: `min-transcription-wave-not-wav`. |
| `transcribe-audio`: malformed responses | Fault added: `min-transcription-malformed-segment-dropped`. |

Test counts went from 139 (68 usage, 71 internal) to 128 (58 usage, 70 internal). No assertion was dropped: each merged case keeps its assertions in the test it joined.

## T6 cold reader

T6 cold reader (`lugos-aj9.6`, FR-USE7): connect-an-agent-to-a-chat-endpoint now says why `Usage` has no total and computes it, and shows `maxRetries`, `random` and `sleep` applied to each model call of an agent run (a 503 before each of two model calls). Report: [provider-http.final.json](provider-http.final.json), 75 of 75 caught, none lost.

## Judge findings

M10 judgment (`lugos-aj9.7`): **F8:** "call" reworded to "tool call" or "function call" in two usage tests. `src/` unchanged. Report: [provider-http.final.json](provider-http.final.json), 75 of 75 caught, none lost.

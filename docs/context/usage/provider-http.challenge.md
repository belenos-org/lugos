# Challenge: `@lugos/provider-http` usage suite (M10, T4)

Challenger for task lugos-aj9.4, on branch `m10/provider-http` at `aaf5755`. Inputs read: the root, `packages/` and `packages/provider-http/` `AGENTS.md`, plan.md "M10 — specification", the guide, the README, the registry [provider-http.md](provider-http.md), the catalogue, the baseline and writer reports, and `git diff 67d009e..HEAD` for `packages/provider-http/test`, including the six deleted `unit/` files. All runs in the pinned Bun 1.4.5 image with `--network=none`. No test, source, registry or catalogue file was changed by this challenge; `scripts/faults/provider-http.json` was swapped for the runs below and restored with `git checkout`.

## What was verified and holds

- **Replay of the catalogue** (`bun scripts/faults.ts provider-http`): 45 caught, 0 survived, 0 build errors. Every fault caught in the baseline is still caught (FR-USE4). Each of the 45 is caught by at least one of the 13 usage `describe` blocks on its own, as the writer claims.
- `bun test packages/provider-http/test`: 135 pass, 0 fail, 26 files. Counts match the registry: 64 usage + 69 acceptance + 2 endpoints; 153 before (74 unit + 77 acceptance + 2 endpoints); the 8 cases removed from kept acceptance files are the 8 the registry lists.
- `check-criteria`: green (exit 0); every criterion ID of the removed tests is still carried by its kept acceptance test.
- `check-usage`: `@lugos/provider-http .: 13/15 used, 2 excluded, 0 missing`. No usage test imports anything but `@lugos/*` and `vitest`; no relative or `src/` import.
- `scripts/ci-local.sh test-node`: exit 0, 784 tests. Note: `provider-http` is not in the `COVERED` list of `vitest.config.ts`, so no Node coverage threshold measures this package, before or after (see C8).
- The deleted unit cases, one by one: chat body (roles, unset options, tool choices, JSON format, token field), the chat stream (empty delta, `[DONE]`, the seven finish reasons, finish without `[DONE]`, the unfinished tool call, fragments without index, errors inside the stream), the error envelopes and the status table, Retry-After seconds, date and over-60 s forms and the jitter, the embeddings body and the five malformed responses, the transcription form, the eight file names and the three malformed transcripts, the credential cases (retry after a sent attempt, no header value in the message, wrong types, per-model credentials on media models), the transport cases (ids, configuration, header override, network error, abort mid-stream, `abortableSleep` through the default sleep), FR-OR13's `content` round trip and the three M7 F1/F2 Open Responses sequences are all carried by a usage case that goes through the public API. **One deleted assertion is not carried: the 8 s backoff cap (C1).**
- README links its usage tests (FR-USE8). No vendor or framework name in the usage tests beyond wire names (`anthropic-version`, the default name `openai-compatible`) and an example URL path. Glossary words are used (*model call*, *tool call*).

## Faults planted by the challenger

14 faults not in the catalogue, each a realistic bug a user would meet through the public API and that the README or the guide promises. Run on the final suite, and the 7 that the usage tests do not catch also on the suite before M10 (`67d009e`, unit tests restored, usage tests removed), to tell a regression from a pre-existing gap.

| Id | File | Guarantee | Final suite | Caught by a usage test | Pre-M10 suite (67d009e) |
|---|---|---|---|---|---|
| `ch-retry-backoff-uncapped` | `src/mapping/retry.ts` | The backoff before a retry is 0.5 s doubled per retry, capped at 8 s (README, Behaviour of chat). | survived | no | caught |
| `ch-chat-tool-calls-arrival-order` | `src/mapping/stream.ts` | Chat tool calls assembled by index come out in index order, whatever order their first fragments arrive in. | survived | no | survived |
| `ch-chat-stops-at-finish-reason` | `src/transport/chat.ts` | With include_usage, the usage chunk that follows the finish_reason chunk is read: usage is the last one reported (README). | caught | no | caught |
| `ch-chat-assistant-content-not-null` | `src/mapping/request.ts` | An assistant message holding only tool calls is sent with content null. | caught | yes | not run |
| `ch-chat-tool-result-string-quoted` | `src/mapping/request.ts` | A string tool result is sent as is, not as a JSON-quoted string. | caught | yes | not run |
| `ch-abortable-sleep-ignores-abort` | `src/transport/http.ts` | The default sleep before a retry rejects with signal.reason as soon as the signal aborts. | caught | yes | not run |
| `ch-sse-utf8-split-across-chunks` | `src/transport/sse.ts` | A multibyte character split across two network chunks of the event stream is decoded intact (text deltas come out as sent). | survived | no | survived |
| `ch-embedding-index-out-of-range-accepted` | `src/mapping/embedding.ts` | embed rejects with a ProviderError unless there is exactly one vector per value: an index past the values is refused. | survived | no | survived |
| `ch-transcription-mpeg-not-mp3` | `src/mapping/transcription.ts` | audio/mpeg is sent as audio.mp3, since endpoints read the format from the extension. | caught | yes | not run |
| `ch-transcription-plain-json-format` | `src/mapping/transcription.ts` | transcribe always asks for verbose_json so that segments come back. | caught | yes | not run |
| `ch-messages-non-object-input-sent` | `src/mapping/messages-request.ts` | A Messages tool_use input that is not a JSON object is sent as {}. | survived | no | survived |
| `ch-messages-empty-tool-input-not-braces` | `src/mapping/messages-stream.ts` | A Messages tool call with no partial_json delta comes out with input {}. | caught | no | caught |
| `ch-credentials-message-leaks-cause` | `src/transport/credentials.ts` | A credentials_unavailable error message holds no header value or key. | caught | yes | not run |
| `ch-content-type-overridable` | `src/transport/credentials.ts` | content-type stays the adapter's whatever headers the caller sets. | caught | yes | not run |

Final suite: 9 caught, 5 survived. Of the 9 caught, 2 are caught only by acceptance tests, not by a usage test. The one survivor that the pre-M10 suite caught is `ch-retry-backoff-uncapped`, caught there by the deleted `unit/mapping.test.ts` case `retryDelay > falls back to exponential backoff with jitter`.

## Findings

**C1 — blocking. A deleted test's caught fault is no longer caught: the 8 s backoff cap.** The deleted case `retryDelay > falls back to exponential backoff with jitter` asserted `retryDelay(10, null, 0) === 8000`. No final test reaches a retry beyond the second: `handle-endpoint-failures-and-retries.test.ts` checks `[500, 1_000]` (maxRetries 2) and one wait per Retry-After form. Planting `Math.min(BASE_DELAY_MS * 2 ** attempt, MAX_BACKOFF_MS)` → `BASE_DELAY_MS * 2 ** attempt` in `src/mapping/retry.ts` survives the final suite and is caught by the pre-M10 suite (`provider-http.challenge-own-on-baseline` run, 2 failing tests, both that case). The README promises the cap ("0.5 s doubled per retry, capped at 8 s"), and a user who raises `maxRetries` would otherwise wait 16 s, 32 s, … This breaks G-1 in substance (the catalogue did not hold the fault, so FR-USE4 cannot see it), and the registry row for `unit/mapping.test.ts` claims "every Retry-After and backoff case" is carried, which is untrue. Expected change: in the 503 case of `handle-endpoint-failures-and-retries.test.ts` (or a new one), use `maxRetries: 6` with `random: () => 0` and assert the waits `[500, 1_000, 2_000, 4_000, 8_000, 8_000]`; correct the registry row; propose the fault to the coordinator for the catalogue.

**C2 — should-fix. The chat tool-call order the test title claims is not tested.** `read-a-streamed-chat-reply.test.ts:68`: "two complete tool-call parts come out, in index order". The first fragments already arrive in index order (0 then 1), so removing the sort in `src/mapping/stream.ts` (`ch-chat-tool-calls-arrival-order`) survives. The README says tool calls are "assembled by `index`". Pre-existing gap (survives on the pre-M10 suite too), but the title now over-claims. Expected change: let index 1's first fragment arrive before index 0's, keeping the expected output.

**C3 — should-fix. The commonest usage shape is not on any usage page.** With `stream_options.include_usage`, servers send usage in a final chunk with no choices, after the `finish_reason` chunk. The usage tests show only usage inline in each chunk. `ch-chat-stops-at-finish-reason` (stop reading at the finish reason, losing that chunk) is caught only by `acceptance/chat.test.ts` FR-P1/FR-P2 and `live-replay`, not by a usage test. The README says "Usage is the last one reported" and `docs/standards.md` lists "usage inline or in a final chunk". Expected change: add the final-chunk form to the first case of `read-a-streamed-chat-reply.test.ts` (or a second stream in it).

**C4 — should-fix. `embed` accepts an index past the values.** `{ data: [{ index: 0, … }, { index: 2, … }] }` for two values resolves with one vector when the out-of-range check is removed (`ch-embedding-index-out-of-range-accepted` survives). The README promises a `ProviderError` "without exactly one vector of numbers per value". Pre-existing gap. Expected change: add that body to the malformed list in `embed-texts.test.ts:91`.

**C5 — should-fix. Two Messages promises have no usage case.** The README: a tool call's input "that is not a JSON object is sent as `{}`", and a tool call with "no delta gives `{}`". `ch-messages-non-object-input-sent` survives every suite; `ch-messages-empty-tool-input-not-braces` is caught only by `acceptance/messages.test.ts` FR-MSG4. Expected change: in `connect-a-messages-endpoint.test.ts`, send a history with a tool call whose input is `[1]` or `"x"` and check `input: {}`, and stream a `tool_use` block with no `input_json_delta`.

**C6 — should-fix. Reading across chunk boundaries is claimed but not tested.** `docs/standards.md`, row "Server-sent events", claims "Reading `data` fields across chunk boundaries"; this change swapped its evidence to `usage/read-a-streamed-chat-reply.test.ts`, whose endpoints answer a single string body (one chunk). Decoding without `{ stream: true }` in `src/transport/sse.ts` (`ch-sse-utf8-split-across-chunks`), which garbles any accented or non-Latin character split between two network reads, survives every suite. Expected change: one usage case whose endpoint returns a `ReadableStream` that splits an event mid-line and a multibyte character (`é`) across two chunks, checking the text delta is intact; or drop the claim from the standards row.

**C7 — nit. The M7 F1/F2 regression case does not say it is one.** The deleted `unit/responses-stream.test.ts` named the M7 judge's F1 and F2 in its header; its replacement, `connect-an-open-responses-endpoint.test.ts:242`, does not. G-2 keeps regression tests: without a marker, a later rationalisation can merge it away (no catalogue fault targets it). Expected change: a one-line comment naming M7 F1/F2 above the case.

**C8 — nit. No coverage gate sees this package.** `vitest.config.ts` `COVERED` omits `provider-http`, so the coordinator's note that usage tests count toward Node coverage does not apply here, and the removal of 74 unit tests is measured by no threshold. Not a G-2 violation (the thresholds did not go down), but the fault replay is the only completeness check for this package: C1 to C6 are what it misses. No change expected from the writer; recorded for the coordinator.

**C9 — nit. An exclusion a type assertion would remove.** `exclusions.json` excludes `ProviderErrorCode` as "read only through `ProviderError.code`". The package rules ask types to be documented with `expectTypeOf`; one line, `expectTypeOf<ProviderError['code']>().toEqualTypeOf<ProviderErrorCode>()`, in the credentials page would use it and show the union. Optional.

## Challenger fault catalogue

Same format as `scripts/faults/provider-http.json`; reports in the session scratchpad (`provider-http.challenge-own.json`, `provider-http.challenge-own-on-baseline.json`).

```json
[
  {
    "id": "ch-retry-backoff-uncapped",
    "file": "packages/provider-http/src/mapping/retry.ts",
    "find": "Math.min(BASE_DELAY_MS * 2 ** attempt, MAX_BACKOFF_MS)",
    "replace": "BASE_DELAY_MS * 2 ** attempt",
    "guarantee": "The backoff before a retry is 0.5 s doubled per retry, capped at 8 s (README, Behaviour of chat)."
  },
  {
    "id": "ch-chat-tool-calls-arrival-order",
    "file": "packages/provider-http/src/mapping/stream.ts",
    "find": "const calls = [...state.calls].sort((a, b) => a.index - b.index)",
    "replace": "const calls = [...state.calls]",
    "guarantee": "Chat tool calls assembled by index come out in index order, whatever order their first fragments arrive in."
  },
  {
    "id": "ch-chat-stops-at-finish-reason",
    "file": "packages/provider-http/src/transport/chat.ts",
    "find": "finished: (state) => state.done,",
    "replace": "finished: (state) => state.done || state.finishReason !== undefined,",
    "guarantee": "With include_usage, the usage chunk that follows the finish_reason chunk is read: usage is the last one reported (README)."
  },
  {
    "id": "ch-chat-assistant-content-not-null",
    "file": "packages/provider-http/src/mapping/request.ts",
    "find": "text === '' && calls.length > 0 ? null : text",
    "replace": "text",
    "guarantee": "An assistant message holding only tool calls is sent with content null."
  },
  {
    "id": "ch-chat-tool-result-string-quoted",
    "file": "packages/provider-http/src/mapping/request.ts",
    "find": "typeof result.output === 'string' ? result.output : JSON.stringify(result.output)",
    "replace": "JSON.stringify(result.output)",
    "guarantee": "A string tool result is sent as is, not as a JSON-quoted string."
  },
  {
    "id": "ch-abortable-sleep-ignores-abort",
    "file": "packages/provider-http/src/transport/http.ts",
    "find": "signal.addEventListener('abort', onAbort, { once: true })",
    "replace": "void onAbort",
    "guarantee": "The default sleep before a retry rejects with signal.reason as soon as the signal aborts."
  },
  {
    "id": "ch-sse-utf8-split-across-chunks",
    "file": "packages/provider-http/src/transport/sse.ts",
    "find": "decoder.decode(value, { stream: true })",
    "replace": "decoder.decode(value)",
    "guarantee": "A multibyte character split across two network chunks of the event stream is decoded intact (text deltas come out as sent)."
  },
  {
    "id": "ch-embedding-index-out-of-range-accepted",
    "file": "packages/provider-http/src/mapping/embedding.ts",
    "find": "index >= count ||",
    "replace": "false ||",
    "guarantee": "embed rejects with a ProviderError unless there is exactly one vector per value: an index past the values is refused."
  },
  {
    "id": "ch-transcription-mpeg-not-mp3",
    "file": "packages/provider-http/src/mapping/transcription.ts",
    "find": "['mpeg', 'mp3'],",
    "replace": "['mpeg', 'mpeg'],",
    "guarantee": "audio/mpeg is sent as audio.mp3, since endpoints read the format from the extension."
  },
  {
    "id": "ch-transcription-plain-json-format",
    "file": "packages/provider-http/src/mapping/transcription.ts",
    "find": "form.append('response_format', 'verbose_json')",
    "replace": "form.append('response_format', 'json')",
    "guarantee": "transcribe always asks for verbose_json so that segments come back."
  },
  {
    "id": "ch-messages-non-object-input-sent",
    "file": "packages/provider-http/src/mapping/messages-request.ts",
    "find": "typeof value === 'object' && value !== null && !Array.isArray(value)",
    "replace": "value !== null",
    "guarantee": "A Messages tool_use input that is not a JSON object is sent as {}."
  },
  {
    "id": "ch-messages-empty-tool-input-not-braces",
    "file": "packages/provider-http/src/mapping/messages-stream.ts",
    "find": "block.json === '' ? '{}' : block.json",
    "replace": "block.json",
    "guarantee": "A Messages tool call with no partial_json delta comes out with input {}."
  },
  {
    "id": "ch-credentials-message-leaks-cause",
    "file": "packages/provider-http/src/transport/credentials.ts",
    "find": "message: 'The credentials could not be resolved: apiKey, headers or body failed',",
    "replace": "message: `The credentials could not be resolved: ${cause instanceof Error ? cause.message : String(cause)}`,",
    "guarantee": "A credentials_unavailable error message holds no header value or key."
  },
  {
    "id": "ch-content-type-overridable",
    "file": "packages/provider-http/src/transport/credentials.ts",
    "find": "if (typeof body === 'string') headers.set('content-type', 'application/json')",
    "replace": "if (typeof body === 'string' && !headers.has('content-type')) headers.set('content-type', 'application/json')",
    "guarantee": "content-type stays the adapter's whatever headers the caller sets."
  }
]
```

## Answer

Writer, single round (lugos-aj9.4), after merging main (`6932505`). Each fix is a usage test change in the commit "Answer the provider-http challenge". Results: the catalogue gives 45 of 45 caught; the challenger's 14 faults give 14 of 14 caught, each by a usage test.

| Finding | Answer |
|---|---|
| C1 (blocking) | **Fixed.** New case in `handle-endpoint-failures-and-retries.test.ts`: `maxRetries: 6`, `random: () => 0`, waits `[500, 1000, 2000, 4000, 8000, 8000]`. `ch-retry-backoff-uncapped` is now caught. The registry row for `unit/mapping.test.ts` is corrected. The fault is proposed to the coordinator for the catalogue (I did not edit the catalogue). |
| C2 | **Fixed.** In `read-a-streamed-chat-reply.test.ts`, the first fragment of index 1 now arrives before that of index 0, and the expected output is unchanged. `ch-chat-tool-calls-arrival-order` is caught. |
| C3 | **Fixed.** New case in `read-a-streamed-chat-reply.test.ts`: usage comes in a final chunk with `choices: []`, after the finish-reason chunk. `ch-chat-stops-at-finish-reason` is now caught by a usage test. |
| C4 | **Fixed.** The `index: 2` body for two values is added to the malformed list in `embed-texts.test.ts`. `ch-embedding-index-out-of-range-accepted` is caught. |
| C5 | **Fixed.** New case in `connect-a-messages-endpoint.test.ts`. A history tool call with input `[1]` is sent as `input: {}`; the assertion is exact (`toEqual`), because `toMatchObject` accepts `[1]` for `{}`. A `tool_use` block with no delta yields input `'{}'`. Both faults are caught. |
| C6 | **Fixed.** New case in `read-a-streamed-chat-reply.test.ts`. The endpoint returns a `ReadableStream` in two chunks, split inside the two bytes of "é" and therefore mid-event. The delta `Café prêt.` comes out intact. `ch-sse-utf8-split-across-chunks` is caught, and the standards row's claim now has evidence. |
| C7 | **Fixed.** A comment naming the M7 judge's F1 and F2 now sits above the function-calls case in `connect-an-open-responses-endpoint.test.ts`. |
| C8 | No action, as the coordinator ruled. For information: the usage tests alone cover 97.39 % of the lines and 90 % of the branches of `packages/provider-http/src`. |
| C9 | **Fixed.** `supply-credentials-at-each-request.test.ts` reads `error.code` into a `ProviderErrorCode` variable. The `ProviderErrorCode` exclusion is removed: 14 exports used, 1 excluded. I did not use `expectTypeOf`, because no test in the repository uses it under both runners. |

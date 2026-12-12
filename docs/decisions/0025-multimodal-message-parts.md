# ADR 0025 — Images and files in messages (M20)

- **Status:** approved (2026-12-10, by the maintainer: "Oui à Q1–Q4, Q6 (b) avec 2 000 par défaut", translated: "Yes to Q1–Q4, Q6 (b) with 2,000 by default"; decisions, 10 Dec, "Maintainer: M20 approved"). Before that: proposed (2026-12-10, by the agent), revised the same day after independent review 1, verdict revise: B1, B2, I1 to I4 and M1 to M7 applied, then after the delta review, approve with changes: I-a, I-b, M-a, M-b applied; dispositions in §12. M20 is outside the delegated approval (M2 to M8, M12 to M14, M16): the maintainer approves this ADR and the [M20 specification](../context/plan.md#m20--specification) himself, and answers the questions of §13.
- **Decider:** the maintainer for the scope (already given: decisions, 10 Dec, "Maintainer: images and files in messages (`lugos-tut`)"), approval, the pin window and the FR-GOV1 amendment, the size numbers, the state version, the input-token bound and the languages; the agent for the design, under the clarification rule of `AGENTS.md`.
- **Sources:**
  - Beads `lugos-tut` and the maintainer's answer, translated from French: "images and files are accepted in messages; this is supported by the AI API schemas such as chat completions, responses, …" (decisions, 10 Dec). The same row keeps the ticket's non-goals ("no audio or video, no hosted file storage, no default upload endpoint") and adds, as the agent's: "the parts are data the caller supplies (inline bytes or a reference the caller gives), never fetched by lugos (no implicit network call), and they travel only in `user` and `tool` parts". The row "Deferred tickets: no review date" (10 Dec) records that the ticket's trigger fired.
  - The reference at `cee32306`, read on 2026-12-10: `core/src/domain/{messages,tool-call,run-state,transition,model-call,events}.ts`, `core/src/runtime/{agent,loop}.ts`, `provider-http/src/{mapping,transport}/*`, `context/src/{domain/redact,runtime/compaction}.ts`, `evals/src/{domain/cases,domain/passages,runtime/judge}.ts`, `otel/src/domain/spans.ts`, `governance/src/runtime/encrypted.ts`, `tools/src/runtime/define-tool.ts`, `testing/src/store-contracts.ts`, `ag-ui/src/domain/mapping.ts`, `a2ui/src/runtime/carriers.ts`; `python/core/src/lugos/core/_domain/{messages,tool_call,json}.py`, `rust/core/src/domain/{messages,tool_call}.rs`; `scripts/lib/{pin,size,size-languages,criteria-languages,parity}.ts`, `scripts/test/{m14,m19}-evidence.test.ts`; `docs/versioning.md`.
  - Wire formats, read on 2026-12-10 (the coordinator's research): Chat Completions, OpenAI Responses and Messages documentation; the vendored Open Responses excerpt `provider-http/test/fixtures/open-responses-2026-04-24/openapi-excerpt.json` (`InputImageContentParamAutoParam`, `InputFileContentParam`, `FunctionCallOutputItemParam`), read directly. OpenTelemetry GenAI semantic conventions v0.1.0 (`BlobPart`, `UriPart`, `FilePart`).
  - A throwaway size spike in the M20 planning worktree (§11), measured with `bun scripts/report-size.ts` on 2026-12-10 and discarded.
  - Deferrals this ADR ends: [ADR 0002](0002-core-runtime-and-provider-contract.md) lines 32 and 222 (file message parts); [ADR 0011](0011-open-responses-and-a2a.md) line 105 (multimodal input); [ADR 0012](0012-open-model-boundary.md) line 144 (images and documents).

## Context

A lugos message carries text only, so no wire format sends an image or a file, although the three formats lugos speaks all accept them. The maintainer decided they enter the message model, in every format.

Facts (observed at `cee32306`):

1. **Messages.** `UserMessage.content` is `readonly TextPart[]` (`core/src/domain/messages.ts:18`); `ToolResult` is `{callId, name, kind: 'value' | 'error' | 'denied', output: JsonValue}` (`tool-call.ts:20-25`), carried whole by the `tool.result` event (`events.ts:25`), by `SerializedRunState.toolResults` and, as an outcome, by journal entries (`transition.ts:106-111`).
2. **Run input.** `run(input: string | undefined, …)` (`agent.ts:88,213`) builds one text part (`agent.ts:231`); `ConversationExchange.input` and `conversation.input` are `string` (`run-state.ts:14-37`); `withHistory` rebuilds text parts (`transition.ts:947`). `SerializedRunState.version` is `1`, and a resume refuses any other (`agent.ts:238`).
3. **Switch sites.** The mappings `request.ts:9-24` (Chat), `responses-request.ts:32-42`, `messages-request.ts:49-85`; `context/redact.ts:35-55`; `context/compaction.ts:65-81` (the trigger's `requestBytes` is the request's JSON bytes; `summarize` receives the head's messages; the head is replaced by a text summary); `evals/cases.ts:43-52`; `evals/judge.ts:37,116-117` (the judge sees a string input only); `otel/spans.ts:276-283`; the wrappers `traced`, `online` and `audited` type `run(input: string)`; `encrypted` seals the conversation input as a string and a journal outcome's `value` (`encrypted.ts:93-125`); `testing/store-contracts.ts:483-490` stores string inputs only. Readers of `tool.result`: `ag-ui/mapping.ts:241` sends `JSON.stringify(output)`; `a2ui/carriers.ts:46` and `evals/passages.ts:50` read `output` of `kind: 'value'` results only.
4. **Wire formats** (read 10 Dec). Images: PNG, JPEG, GIF and WebP in all three.
   - *Chat Completions:* `image_url {url, detail}` takes a URL or a data URL; `file {file_data, file_id, filename}` takes PDF only and has no URL form; media parts in the `user` role only; a `tool` message holds text only.
   - *Responses* (Open Responses excerpt, read directly): `input_image.image_url` is "a fully qualified URL or base64 encoded image in a data URL" (at most 20,971,520 characters); `input_file` has `file_data` ("the base64-encoded data", at most 33,554,432), `file_url`, `filename`, and no `file_id`; `function_call_output.output` is a string or an array of `input_text`, `input_image`, `input_file`.
   - *Messages:* `image {source: base64 | url | file}`, `document {source: base64 PDF | text | content | url | file}`; `tool_result.content` accepts text, image and document blocks.
5. **Request control.** `body` is a shallow top-level merge (`credentials.ts:20-31`) and `prepareModel` sees lugos messages only (ADR 0016), so a caller cannot add a media part to a request today.
6. **The input-token bound.** `requestByteLength` is the request's JSON byte length, "conservative for byte-level tokenizers on text requests" (ADR 0002 §3), recomputed over the whole transcript at every step. Counted as bytes, a 1 MB PNG weighs about 1.4 million tokens at every step; a URL part weighs a few dozen.
7. **Old readers.** Python reads a tagged union and a `Literal` strictly (`json.py:153-170`: an unknown part type or `kind` is `wire_invalid`) but ignores extra keys of a dataclass (`_read_class`, `json.py:204-224`); Rust's `UserPart` and `ToolPart` are internally tagged enums (unknown variant: an error) and `ToolResult` has no `deny_unknown_fields` (`tool_call.rs:48-60`), nor has `ToolResultKind` any variant beyond the three; TypeScript 0.9.0 checks no part on resume. So an unknown part or `kind` fails in Python and Rust, while an extra field is dropped silently by all three.
8. **The frozen reference.** FR-LANG0 (`scripts/lib/pin.ts:206-310`) requires every covered file that differs from the pin (`typescript/packages/*/{src,test}`, `api/*.d.ts`, gate tests) to be listed in `conformance/unpinned.json` with its task and a decisions row; a listed file that the M12, M13 or M14 suite holds needs an `AMENDED` row in that suite's evidence test; a package holding a listed file must stay within its size target. FR-GOV1 (`m14-evidence.test.ts:152-167`) freezes `api/core.d.ts` for ever, every core source file unless `CORE_AMENDED` lists its hash, and the core's line count at `CORE_LINES` (2,229). M19's FR-PRO0 accepts entries of a later milestone under a maintainer's row (`m19-evidence.test.ts:63-90`).
9. **Ports and data.** The corpus `conformance/corpus/{typescript-0.9.0,python-0.1.0,rust-0.1.1}` must keep resuming in every language (ADR 0023); `docs/versioning.md` promises that a state resumes in any later release, not in an earlier one. `check-criteria` counts Python and Rust titles only for a milestone implemented in their language, and the `scripts/test/*.check.ts` names always (`criteria-languages.ts:55-105`).
10. **Sizes** (`report-size`, 10 Dec): TypeScript core 2,229 / 2,300, `provider-http` 1,606 / 1,650, `otel` 647 / 650, `context` 174 / 350, `evals` 1,420 / 1,500, `governance` 1,031 / 1,100, `testing` 2,325 / 2,350, `tools` 500 / 600, `ag-ui` 594 / 600, `a2ui` 400 / 400. Python core 3,225 (tripwire 3,250, target 3,400); Rust core 3,764 (3,800 / 3,950).
11. **Timing.** M19 freezes `typescript/` (FR-PRO0) and the Python core (NFR-PRO3): M20 starts after M19's exit.

## Decision

### 1. Two parts, inline or by reference

- `ImagePart = { type: 'image', mediaType, data } | { type: 'image', mediaType, url }` and `FilePart = { type: 'file', mediaType, filename?, data } | { type: 'file', mediaType, filename?, url }`; `ContentPart = TextPart | ImagePart | FilePart`. `data` is base64 (RFC 4648 §4, padded, no whitespace or data-URL prefix); exactly one of `data` and `url`. Glossary: *image part*, *file part*, *media part* (either of them), *content part*.
- `UserMessage.content` becomes `readonly ContentPart[]`. Assistant and system messages are unchanged: models do not return images in these formats, and the system role stays trusted text (`AGENTS.md`, Security).
- Media types: images `image/png`, `image/jpeg`, `image/gif`, `image/webp`; files `application/pdf` only, the one file type all three formats take. Widening the list is additive.

### 2. A URL is the caller's choice and the provider's fetch

- In a user message, `url` must be an absolute `https:` URL without userinfo (`user:pass@` is refused: a credential would persist and travel). lugos never dereferences it; the provider fetches it.
- ADR 0011 line 105 deferred multimodal input beside hosted tools, whose stated reason is that "they would make the provider act on the network for lugos". A hosted tool lets the *model* decide what the provider fetches, at any step. A URL part is a value the *caller* wrote into the input, like any field of its request: lugos adds no fetch and no decision to fetch. The README says that the provider contacts that host.
- **Tool content is inline only** (§4): a tool, or through it an MCP or A2A server, could otherwise choose a URL that the provider fetches, and under prompt injection put data in its query string: an exfiltration channel nobody approved. The MCP and A2A follow-ups inherit the rule.
- URLs persist: in checkpoints, conversations and evaluation cases, signed URLs included; only OpenTelemetry withholds them (§7). The README says so.

### 3. No provider file ids

No part refers to a provider's stored file (`file_id`, Messages `file` source): that needs an upload endpoint and a hosted store, non-goals of `lugos-tut`. Documented gap.

### 4. Tool content, visible to old readers

- A tool returns `toolContent(content, output?)`, branded like `toolError`; its parts are inline media or text. The result is `{callId, name, kind: 'content', output, content}`: a **new `kind`**, `output` the JSON value (default `null`), `content` the parts. Glossary: *tool content*. `defineTool` validates `output` only. The end tool may not return tool content (`tool_failed`: the run's output is JSON). A journal entry records it as a new outcome type `attached` (`{type: 'attached', value, content}`, a past-tense verb like `returned`, `coded` and `threw`, `transition.ts:110`), which `encrypted` seals whole.
- Why a new `kind`, not an optional field (B2): every reader of a `ToolResult` (messages, `toolResults`, events, journals) in Python and Rust rejects an unknown `kind` and an unknown outcome type (fact 7), so a record with tool content fails closed there, while an extra field would be dropped silently. Readers that only branch on `kind === 'value'` (`a2ui`, `evals` passages) skip it unchanged (so a `content` result yields no activity and no passages, documented), and `output` stays present for every other reader, so `a2ui` (400 / 400) and `ag-ui` (594 / 600) need no change. TypeScript releases before M20 would send `output` and drop the content: outside the versioning promise (fact 9), stated in `versioning.md`. Dropping `output` from content results would make them fail at the provider too, at the cost of a union every reader of `output` must handle (a2ui over its target); rejected.
- Messages: `tool_result.content` = a text block holding the output's text, then one block per part. Responses: `function_call_output.output` = an `input_text` holding the output's text, then one item per part.
- **Chat Completions refuses** a request it cannot carry (tool content; a PDF by URL): a `ProviderError` with the new code `mapping_unsupported`, status 0, not retryable, in the stream's `error` part with `requestSent: false` (not charged), before any request. The tool has already run, side effects included, and every later model call of that run is refused the same way; the README says so and names the remedy: a `prepareModel` middleware that replaces tool content by its output. No silent move to a `user` message.

### 5. Run input and conversations

`RunInput = string | readonly ContentPart[]`; `run(input: RunInput | undefined, …)`. A string keeps today's meaning exactly. `ConversationExchange.input` and `conversation.input` become `RunInput`; the three wrappers and `encrypted` follow; `@lugos/testing`'s conversation store contract gains a round-trip case with an array input (review I3). `caseFromRun` keeps a text-only input as its text and otherwise its parts (`RunCase.input: RunInput`). The judge sees a text rendering: text parts as they are, each media part as `[image image/png]` or `[file application/pdf report.pdf]`, never bytes or a URL.

### 6. The core checks syntax only

`run()` throws `LugosConfigError` naming the first faulty part: an empty list, a media type outside its kind's list, `data` that is not base64, both or neither of `data` and `url`, a `url` that is not absolute `https:` or carries userinfo, an empty `filename`. Tool content is checked when returned, with one more rule (no `url`); a faulty one becomes `tool_failed`. No size cap and no sniffing: limits are the provider's (the README quotes fact 4's, dated, and that Bedrock and Google-managed Vertex take base64 sources only), policies the caller's.

### 7. Data, events, telemetry, redaction, compaction, fixtures

- **Checkpoints, records and events carry the bytes.** A run with inline media writes them in every checkpoint and record, and `tool.result` events carry tool content whole. Event readers: `ag-ui` sends `output` only (AG-UI's `TOOL_CALL_RESULT` content is a string), `a2ui` makes no activity of a `content` result, and `evals` passages read `value` results only (`passages.ts:50` unchanged), so a tool that returns tool content contributes no passages; documented. Sealed stores seal media like any JSON.
- **OpenTelemetry never records media.** With `content: 'span'`, a media part is recorded as `{type: 'blob', modality, mime_type}` without `content`, modality `image` or `document`; for a URL part this departs from the conventions' `UriPart`, whose `uri` is required, because the URL may be signed. Tool content is not recorded; `redact` sees text only.
- **Context.** Redaction leaves media parts unchanged (it cannot scrub an image; a `prepareModel` middleware may drop them). Compaction's `requestBytes` becomes `requestByteLength(request, {mediaTokens})` with a new `mediaTokens` option of `compaction` (default the core's), so media weigh as in the budget; `summarize` receives the head with its media parts, and media in the head survive only through the caller's summary; both documented.
- **Fixtures** record each base64 payload as its byte size and SHA-256 (decisions, 29 Nov 23:06), never the bytes; they are hand-built from tiny test images.

### 8. The state version stays 1 (Q3)

The change is additive; every existing record is valid as is, and the corpus resumes unchanged. A record with a media part in a user message, or with tool content (§4), fails closed in Python and Rust readers that predate the port wave: `wire_invalid` in Python, an unknown-variant error in Rust; M20 pins both by container checks. A TypeScript release before M20 is not promised to read a later record (`versioning.md`, which gains that sentence); a media part in a user message makes its request malformed (an inference, not tested), tool content is dropped.

### 9. The input-token bound with media (Q6)

Proposed: the bound counts each media part as a fixed number of tokens, `budget.mediaTokens` (default 2,000, a proposal for the maintainer, exported as `MEDIA_TOKENS`), plus the JSON bytes of the message with each `data` payload left out; a URL part's own bytes (its URL and media type) still count, since they are sent as text. One rule, in one function: the export becomes `requestByteLength(request, options?: {mediaTokens?: number})`, keeps its name (a rename would break callers of 0.9.0 for a word), and its documentation says that it counts bytes and media parts, no longer bytes only; the core's incremental `messageBytes` (`transition.ts`, through `jsonByteLength`) uses the same per-message rule with `state.budget.mediaTokens`. `compaction` gains a `mediaTokens` option to pass the same number; exposing the budget on `PrepareContext` (`middleware.ts:22-24`) was rejected, as a wider API (every hook's context) for one middleware. It is an estimate, not a bound: an image can cost more, a long PDF much more; the reported usage stays the charge, and a caller-supplied token counter stays the precise remedy (ADR 0002 §3). The alternative, bytes as tokens, keeps the guarantee for large images only and refuses most inline images under any budget below their base64 size, at every step.

### 10. Pin window and frozen gates (Q1)

The pin stays where M19 leaves it until the port wave, so every M20 change to a covered file enters `conformance/unpinned.json` under "M20 T…" and the maintainer's row approving M20: the changed files of `packages/{core,provider-http,otel,context,evals,governance,tools,testing}/{src,test}`, their `api/*.d.ts`, and `scripts/test/m14-evidence.test.ts`. FR-GOV1 is amended by that row: `api/core.d.ts` may change in M20, `CORE_AMENDED` lists each changed or added core file with its hash, and `CORE_LINES` moves to the measured count. New tests go in new files, so the M12 to M14 suites need no `AMENDED` row; a suite-held file that must change gets one in the same task.

## 11. Sizes (Q2)

The spike implemented the first draft (an optional `content` field, `text/plain` files) in TypeScript, checked with `tsc` and Biome, measured and discarded: core 2,308 (+79), `provider-http` 1,686 (+80), `otel` 668 (+21), `evals` 1,434 (+14), `governance` 1,037 (+6), `context` 176 (+2). Re-derived for this revision, not measured: core +18 (§9's bound, option and the shared per-message rule), +8 (the `content` kind and `attached` outcome), +5 (end-tool, tool-content URL and userinfo rules); `provider-http` −3 (no `text/plain`); `evals` +10 (judge rendering); `governance` +6 (sealing the `attached` outcome); `testing` +12 (the contract case, re-measured by T4 before it is written); `tools` +5; `context` +2 (the `mediaTokens` option).

| Package | Now / target | Estimate | Proposed target / M20 tripwire |
|---|---|---|---|
| core | 2,229 / 2,300 | 2,335–2,360 | ~~**2,375 / 2,360**~~ ~~**2,420 / 2,400**~~ **2,650 / 2,650** (amendments of 2026-12-10 and 2026-12-12) |
| provider-http | 1,606 / 1,650 | 1,685–1,700 | **1,750 / 1,720** |
| otel | 647 / 650 | 668–675 | **700 / 685** |
| testing | 2,325 / 2,350 | 2,337–2,345 | ~~unchanged / 2,348~~ ~~**2,500 / 2,500**~~ **3,200 / 3,200** (amendments of 2026-12-11 and 2026-12-12) |
| evals, governance, context, tools | within target | ≤ 1,450, 1,045, 180, 510 | unchanged |
| ag-ui, a2ui, hitl, mcp, a2a, models, rag | — | unchanged | unchanged |

TypeScript targets warn; FR-LANG0 fails a package above its target once it holds a listed file (fact 8); the tripwire is ADR 0009's stop rule. `core/AGENTS.md` and `design.md` state the core target and change with it. Ports (the port wave's ADR re-measures): Python core about +175 → 3,400, Rust core about +195 → 3,960, both above their tripwires.

*Amendment of 2026-12-10 (decisions, 10 Dec, "Maintainer: M20 core size, the ag-ui usage test and T11 (`lugos-5jr`)"):* T2 (`lugos-8b2.2`) stopped at the core tripwire, as ADR 0009 says: it measured 2,388 non-test lines, the overrun coming from the approved rules (part validation, tool content), not from formatting. The maintainer's answer, translated from French: "2,420 / 2,400". The core's M20 target becomes 2,420 and its tripwire 2,400, leaving 12 lines for the judge's corrections; the other rows of the table are unchanged. The same row lets T2 amend one line of `ag-ui/test/usage/decide-in-start-who-runs-what.test.ts` (it reads `part.text` on a user part), outside §10's package list, and adds `lugos-5jr` to M20 as T11: TypeScript `provider-http` refuses HTTP redirects (`fetch` with `redirect: 'error'`), as the Python and Rust transports already do, its files within §10's list.

*Amendment of 2026-12-11 (decisions, 11 Dec, "Maintainer: lugos-9tm.16 testing size (ADR 0028 §4)"):* the shared run-handle contract of `lugos-9tm.16` ([ADR 0028](0028-run-handle-contract.md) §4) brings `@lugos/testing` to 2,486 non-test lines, above the M20 tripwire of 2,348 that FR-MED21 checks. The maintainer's answer: "(a) Raise the testing size targets to TS 2,500 and Python 3,100". The `testing` target (`SIZE_TARGETS`, NFR-3) becomes 2,500 and its M20 tripwire 2,500, raised with it to the target (no decisions row sets a margin between the two); `m20-evidence.test.ts` (`M20_SIZES`, FR-MED21) states the new numbers. The other rows of the table are unchanged.

*Amendment of 2026-12-12 (decisions, 12 Dec, "Maintainer: M24 sizes of testing and core"):* M24 needs more room in two packages. The contract of `RecordStorage` brings `@lugos/testing` to 3,041 non-test lines, and the prototype of `authorize` brings the core to 2,533. The maintainer's answer: "Oui aux deux limites : testing 3 200 et core 2 650". The `testing` target and its tripwire become 3,200, the core's 2,650, each tripwire equal to its target. `m20-evidence.test.ts` (`M20_SIZES`, FR-MED21) states the new numbers; the other rows of the table stand.

## Consequences

- A caller sends images and PDFs to the three formats, in a user message or, inline, in a tool result, and a conversation remembers them. Chat Completions refuses tool content up front.
- `ConversationStore` implementations receive `input` arrays: a store typed `input: string` stops compiling. npm is at 0.9.0, so this ships as a minor version; stores that persist JSON need no change.
- Checkpoints and events grow with inline media; telemetry stays free of media and URLs.
- Until the port wave, a record with media does not resume in Python or Rust, and `docs/compatibility.md` says so.

## Alternatives rejected

- **A generic media part, or OpenTelemetry's shapes:** one shape for unequal rules, names foreign to the wire formats.
- **Bytes as `Uint8Array`:** not JSON; **data URLs as the inline form:** Messages wants raw base64 and a separate media type.
- **Fetching `url` in lugos:** an implicit network call (`AGENTS.md`). **URLs in tool content:** §2.
- **An optional `content` field on any result** (the first draft): dropped silently by every old reader (fact 7).
- **Moving tool content to a `user` message for Chat Completions:** changes the conversation and moves untrusted content where the caller did not put it.
- **A size cap in the core:** a policy; providers differ.
- **`SerializedRunState` version 2, or version 2 only for states holding media:** the new `kind` and part types already fail closed in Python and Rust, and two versions would be read for ever; version 2 would only add a refusal by pre-M20 TypeScript, which the versioning promise does not cover.

## Superseded deferrals

When the maintainer accepts this ADR, ADR 0002 lines 32 and 222, ADR 0011 line 105 and ADR 0012 line 144 each gain a dated note "superseded by ADR 0025" (`docs/AGENTS.md`); the note on ADR 0011 cites §2's distinction from hosted tools. A proposed ADR supersedes nothing.

## Follow-ups

- The Python and Rust port wave (Q4).
- MCP and A2A media mapped to tool content, inline only; AG-UI multimodal input.
- Provider file ids (§3); a caller-supplied token counter (§9).

## 12. Review dispositions

Independent review 1 (10 Dec), revise: B1, B2, I1 to I4 and M1 to M7 applied.

- B1 (frozen-reference gates) applied as fact 8, §10, Q1's window and FR-GOV1 amendment, and the spec's FR-MED22 (T1) and FR-MED0.
- B2 (old readers drop an extra field) verified (`json.py:204-224`, `tool_call.rs:48-60`) and applied as the `content` kind and the journal outcome (§4), §8, Q3, and FR-MED16's tool-content record.
- I1 (A2) verified (`criteria-languages.ts:55-105`) and applied as `scripts/test/m20-python.check.ts` and `m20-rust.check.ts`, one per image, since the uv and Rust images each run their own `.check.ts` lines in `ci-local.sh`; no Python or Rust test file is added, so `check-parity` is untouched (it would accept a module with no `Ports:` line, `parity.ts:172`, and refuses only a `Ports:` name outside the suite, `parity.ts:320`).
- I2 (budget) applied as §9's fixed amount per part, Q6 as a choice, FR-MED18's allowed and refused cases.
- I3 (switch sites) applied: judge and compaction (§5, §7), the testing contract case (§5, §11), `tool.result` readers (§7); sizes re-derived (§11).
- I4 (security) applied: ADR 0011's reason answered, tool content inline only, userinfo refused, URL persistence stated (§2).
- M1 modality `document` and the `blob`-for-URL departure stated (§7). M2: A3 covers Chat `file_data`, FR-MED5 states no data URL as fact. M3 in §6 (README). M4: *media part*, *tool content* in §1, §4 and T1. M5: no live call is the agent's decision (spec, NG4). M6 in §4. M7: FR-MED0 reads M19's status line in `plan.md`.

Delta review (10 Dec), approve with changes: I-a, I-b, M-a, M-b applied. I-a as `requestByteLength(request, {mediaTokens})`, the same rule in the incremental count, a `compaction` option, a URL part's own bytes still counted (§7, §9, FR-MED12, FR-MED19). I-b as FR-MED16 asserting `wire_invalid` and the field path in Python (`invalid()` gives "<path> must be <expected>", `json.py:69-71`), the variant name in Rust. M-a as passages reading `value` results only (§4, §7, FR-MED13). M-b as the outcome `attached`, glossary rows *image part* and *file part* beside *media part*, T4 re-measuring `testing` first, and Q1's row titled "Maintainer: M20 approved", which the `LATER` and `LATER_MILESTONE` rules of `m19-evidence` and `m18-evidence` accept (FR-MED22).

## 13. Questions for the maintainer

- **Q1.** Approve M20 (this ADR and the specification), and with it a decisions row titled "Maintainer: M20 approved" that opens the pin window for M20's tasks and amends FR-GOV1 (`api/core.d.ts` may change, `CORE_AMENDED` rows, `CORE_LINES` moved), §10. Recommendation: approve.
- **Q2.** The sizes of §11: core 2,375 / tripwire 2,360, `provider-http` 1,750 / 1,720, `otel` 700 / 685, `testing` tripwire 2,348; and the matching lines of `core/AGENTS.md` and `design.md`. Recommendation: approve; T2 re-measures before passing 2,340.
- **Q3.** The state version stays 1 (§8): records with media or tool content fail closed in pre-wave Python and Rust; pre-M20 TypeScript is outside the promise. Recommendation: yes.
- **Q4.** Languages: the reference alone in M20, then one Python and Rust port wave. Recommendation: yes, because ports implement the reference's tests at a pin (ADR 0018); the reference generates the fixtures that become their oracles; both port cores pass their tripwires, which the wave's ADR settles on measured numbers; M20 stays reviewable. Cost: no cross-language resume of media records until the wave, and the window stays open until then.
- **Q6.** The input-token bound with media (§9): (a) bytes as tokens, a guarantee for large images that refuses most inline images under typical budgets, every step; (b) a fixed amount per media part, `budget.mediaTokens`, default 2,000, an estimate. Recommendation: (b), with the default for you to set.

(Q5 of the first draft, live calls, is no longer a question: the agent decided none; see the specification's NG4.)

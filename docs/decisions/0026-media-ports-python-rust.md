# ADR 0026 — Python and Rust ports of images and files in messages (M21)

- **Status:** proposed (2026-12-10, by the agent). M21 is outside the delegated approval (M2 to M8, M12 to M14, M16): the maintainer approves this ADR and the [M21 specification](../context/plan.md#m21--specification) himself, and answers the questions of §14. No independent review has run yet; §13 will hold its dispositions.
- **Decider:** the maintainer for the scope (already given: decisions, 10 Dec, his request translated from French: "Yes, prepare M21: Python and Rust port of M20 with 19v, 7hl and n7x"), approval, the pin window and the gate amendments, the size numbers, the redirect outcome and the release versions; the agent for the design, under the clarification rule of `AGENTS.md`.
- **Sources:**
  - [ADR 0025](0025-multimodal-message-parts.md) (M20, approved and accepted on 10 Dec), §1 to §11 and Q4 ("the reference alone in M20, then one Python and Rust port wave"); the [M20 specification](../context/plan.md#m20--specification) (FR-MED0 to FR-MED22, NG2); the M20 commits `b4e3018d..7a6eca59`; the decisions rows "(agent) M20 T1" to "(agent) M20 T11", "(agent) M20 T8 fixes", "Maintainer: M20 approved", "Maintainer: M20 core size, the ag-ui usage test and T11 (`lugos-5jr`)", "Maintainer: M20 T2 may add `content` to the wire keys of `ToolResult` (FR-LANG4)" and "Maintainer: M20 accepted; push of `main`"; [usage/m20-red-evidence.md](../context/usage/m20-red-evidence.md).
  - The earlier port waves: [ADR 0018](0018-multi-language-ports.md) (method, gates, §11 dependencies), [ADR 0020](0020-pin-window-and-follow-ups.md) §1 (the pin window), [ADR 0021](0021-models-context-governance-ports.md) §2 (the wave pattern), [ADR 0023](0023-multi-language-release-policy.md) (versions, the matrix, Q5 and Q7), [ADR 0024](0024-python-protocol-ports.md) (M19); the M15, M18 and M19 specifications; the decisions rows "(agent) M19 T10: the pin moves to `311895a3`" and "(agent) `lugos-t72`: the pin moves to `a912c290`".
  - Beads `lugos-8op` (the M21 epic), `lugos-19v`, `lugos-7hl`, `lugos-n7x`, read on 10 Dec; the two uncommitted `python/` edits of `lugos-19v` in the main checkout (`git diff -- python/`), read, not taken.
  - The tree at `7a6eca59` (pin `311895a3`, window open with 67 M20 entries): `scripts/test/m20-evidence.test.ts`, `m14`, `m15`, `m16`, `m18` and `m19-evidence.test.ts`, `scripts/test/m20-python.check.ts`, `m20-rust.check.ts`, `scripts/lib/{pin,parity,criteria,criteria-languages,size-languages,compatibility}.ts`, `scripts/conformance/media.ts`, `conformance/unpinned.json`, `conformance/divergences.md`; the reference's M20 sources and tests; the Python and Rust counterparts named in fact 3; `bun scripts/report-size.ts`, run on 10 Dec at `7a6eca59`.

## Context

M20 gave the TypeScript reference image and file parts, run input, tool content, `budget.mediaTokens`, the provider mappings and `mapping_unsupported`, and their handling in six packages. The ports cannot read a record that holds any of them: they refuse it, by design (ADR 0025 §8), and `docs/compatibility.md` says so. M20 left three things open for the port wave: the ports themselves, the pin (which stays at `311895a3` with M20's window open, ADR 0025 §10) and the freeze of `python/`, `rust/` and `conformance/corpus/` (FR-MED0). The maintainer also put three tickets in the wave: `lugos-19v`, `lugos-7hl` and `lugos-n7x`.

Facts (observed at `7a6eca59` unless marked as an inference):

1. **The delta to port** is ADR 0025 §1 to §9, as built: `domain/content.ts` (new, the part rules: media types, a padded base64 regular expression, exactly one of `data` and `url`, an absolute `https:` URL without userinfo through `URL.canParse`, a non-empty `filename`, no URL in tool content), `messages.ts`, `tool-call.ts` (kind `content`, `toolContent`, `isToolContent`), `transition.ts` (outcome `attached`, the per-message byte rule with `mediaTokens`), `run-state.ts`, `budget.ts` (`MEDIA_TOKENS` = 2,000), `model-call.ts` (`requestByteLength(request, {mediaTokens})`), `runtime/{agent,loop}.ts`; `provider-http` `mapping/{request,responses-request,messages-request,errors}.ts` and `transport/{sse,chat,responses,messages}.ts` (the body is built lazily, so a refusal becomes an `error` part with `requestSent: false`); `otel` `domain/spans.ts`, `runtime/traced.ts`; `context` `domain/redact.ts`, `runtime/compaction.ts`; `evals` `domain/cases.ts`, `runtime/{judge,online}.ts`; `governance` `runtime/{encrypted,audited-agent}.ts`; `tools` `runtime/define-tool.ts`; `testing` `store-contracts.ts`. The parts are validated at `run()` (`agent.ts:236`) and when a tool returns (`loop.ts:356`), never when a record is read.
2. **The reference's tests of M20** are 16 new test files and 8 changed ones under `typescript/packages/*/test` (about 35 new `it` entries, counted by name; the exact count is the spec suite's at the move). While the window is open, a new file stays out of `conformance/spec-suite.json` and a changed one keeps its pinned entries (`scripts/conformance/spec-suite.ts:168-205`); they enter the suite when the pin moves. The 16 new files sit in strict folders (`acceptance`, `unit`, `contracts`, `endpoints`) except four `usage` files.
3. **Port seams.** Python: `core/_domain/{messages,tool_call,outcomes,transition,run_state,budget,model_call}.py`, `_runtime/{agent,loop}.py`; `provider-http/_mapping/{request,messages_request,responses_request,errors}.py` and `provider.py:59`, which builds the body eagerly, before the stream starts; `otel/_domain/spans.py`, `_runtime/traced.py`; `context/_domain/redact.py`, `_runtime/compaction.py`; `evals/_domain/cases.py`, `_runtime/{judge,online}.py`; `governance/_runtime/{encrypted,audited_agent}.py`; `tools/_runtime/define_tool.py`; `testing/_store_contracts.py`. Rust: the same modules under `rust/<crate>/src/`, with `ToolResultKind` (`core/src/domain/tool_call.rs:36-38`) not `#[non_exhaustive]` and matched exhaustively in `otel/src/domain/spans.rs:218-221`; `UserPart` (`messages.rs:24-32`) is `#[non_exhaustive]`; the provider maps `serde_json::Value`, with an infallible body closure (`provider.rs:180`, called eagerly at `transport/models.rs:171`). Python's wave-4 readers of a `ToolResult` need no change: `ag-ui` sends `output` (`_domain/mapping.py:221-226`), `a2ui` skips any result that is not `value` (`_runtime/carriers.py:60`); `mcp`, `a2a` and both `hitl` read no part or result. `rag` reads `output` of any kind, which a `content` result keeps.
4. **The JSON layers.** Python's generic reader picks a union member by its `@tag` and makes both `data` and `url` optional, so "both" and "neither" read silently (`json.py:116,189-201`); a `str | tuple[ContentPart, ...]` field needs `TAGGED` metadata to write its parts' tags (`json.py:126-140`). Rust's internally tagged `UserPart` takes new variants; an untagged `RunInput` enum fits; a flattened untagged source would also read "both" silently. Reading JSON that is not one of the reference's forms is already `wire_invalid` in Python and an `Err` in Rust (divergence D-2).
5. **Base64 and URLs without a dependency.** Python has `re` and `urllib.parse`; `urlsplit` reads `https:host` (no slashes) with an empty host, which `URL.canParse` accepts and normalises. Rust's core depends on `serde`, `serde_json` and `futures` only; `regex` is allowed in `lugos-testing` and `lugos-evals` alone, and there is no URL crate (`rust/AGENTS.md`, ADR 0018 §11). `provider-http`'s `transport/base64.rs` encodes only, and core may not depend on `provider-http`. A strict check of RFC 4648 §4 syntax is a few lines of `std`; so is a check of an `https` scheme, a non-empty host and no `@` in the authority (`provider-http`'s `base_url.rs:19-31` already splits an authority) — an inference until written.
6. **The gates that hold the ports.**
   - FR-MED0 (`m20-evidence.test.ts:479-531`) requires the pin to be `311895a3`, every window entry to be an `M20 T…` task under M20's rows, and every file under `python/`, `rust/` and `conformance/corpus/` to equal M20's base `b4e3018d` (hashed from the working tree, `:185-200`). It has no rule for a later milestone, unlike FR-PRO0 (`m19-evidence.test.ts:66,78-87`) and FR-PRT0 (`m18-evidence.test.ts:73,93-101`), which accept a later milestone's entries under a `Maintainer:` row. `m20-evidence.test.ts` and its base fixture are not in the pin record of `311895a3`, so they are not yet frozen; they will be at the next move.
   - FR-MED16 is covered only by `m20-python.check.ts` and `m20-rust.check.ts` (`ci-local.sh:285,337`), which assert that the unchanged readers refuse the two records of `conformance/fixtures/media/`; `*.check.ts` files are not pin-covered (`pin.ts:165-167`). `check-criteria` has no way to retire a criterion of a milestone that is done: its ID must keep a test title (`criteria.ts:26,202-212`).
   - `check-parity` enforces `pending` gaps in every wave, since M15, M18 and M19 are done (`parity.ts:70-78,414-417`); after a move, a new suite entry with no row, or a total that lags the suite, fails (`parity.ts:400-402,436-447`). A `Ports:` line naming a file outside the suite fails (`parity.ts:320`); a module with `Ports: none` is accepted (`parity.ts:172`). The `lugos-t72` and wave-3 adversarial moves wrote their port tests under `Ports: none` while the window was open and switched them to the reference file in the move commit (decisions, 9 Dec).
   - Size literals in pinned gate tests: `size-languages.test.ts:138` (`SIZE_TARGETS_PY`, core 3,400), `size-rust.test.ts:122` (`SIZE_TARGETS_RS`, core 3,950), `parity-wave3.test.ts:286` (`SIZE_TRIPWIRES_RS`, context 420). Waves 1 and 2 keep their tripwires in a doc comment only (`size-languages.ts:20-30,50-58`): passing one is ADR 0009's stop rule, not a failing gate.
   - `check-criteria` reads `**Implementations:**` as a comma-separated list (`criteria-languages.ts:28-47`), counts the reference's and the `*.check.ts` titles always, and Python and Rust titles only for a milestone implemented in their language; it enforces coverage only for a milestone in exit or done (`criteria.ts:26`).
7. **Run fixtures across languages.** `conformance/fixtures/runs/` is a closed list of ten cases, each `record.json`, `resume.json`, `expected.jsonl`, `final-record.json` (`scripts/test/conformance/runs.test.ts:33,78-79`; the Python and Rust readers and writers assert ten cases: `test_write_runs.py:30`, `test_run_fixtures.py:93`, `conformance_write_runs.rs:35`, `conformance_runs.rs:30`). The two media records are single files written by `scripts/conformance/media.ts` from `MEDIA_CASES`, whose `RunSetup`s already hold a write half and a resume half (`media.ts:48-89`). `scripts/conformance/interop.ts` reads `runs/` only.
8. **`lugos-7hl`.** `ag-ui/src/domain/mapping.ts:159` writes `result: event.output` unless the output is `undefined`, so a run whose output is `null` gives `"result": null`; the vendored `conformance/ag-ui/schema.json` (`RunFinishedEvent.result`: `{"not": {"type": "null"}}`) forbids it, and the official `null-omission.json:742-762` (`run_finished_with_explicit_optional_nulls`) expects it left out. Python copies it (`python/ag-ui/.../_domain/mapping.py:166`), and its fixture test skips that official case (`test_agui_fixtures.py:89-90,142-181`). No reference or Python test asserts `result: null`, and no interop stream reaches it (`test_write_streams.py:17` writes six handler cases whose runs end with no output). `@ag-ui/client` 1.0.5 strips a `null` `result` before it verifies (an inference from its built code).
9. **`lugos-n7x`.** TypeScript passes `redirect: 'error'` (`provider-http/src/transport/http.ts:73-78`), so a 3xx rejects like a network failure: `ProviderError` `provider_error`, status 0, retryable (`mapping/errors.ts:8`), retried under `maxRetries`; `test/endpoints/redirects.test.ts:79-103` asserts two requests, `redirect: 'error'` and status 0 for five endpoints. Python's `stdlib_transport` (`http.client`) and Rust's `ureq` transport (`max_redirects(0)`, `max_redirects_will_error(false)`, `ureq.rs:72-74`) return the 3xx, which the retrying `post` maps to `provider_error` with that status, not retryable (`_mapping/errors.py:24-26`, `mapping/errors.rs:55-57`): one request. No language sends anything to the redirect's target. `ProviderError` takes an explicit `retryable` (`errors.ts:34`). The redirect refusal is unreleased: npm 0.9.0 predates M20 T11. The last divergence row is D-52; FR-LANG41 (`m15-evidence.test.ts:237-263`) requires each row to be cited by a parity map or by Python or Rust code.
10. **`lugos-19v`.** The two edits (status line and install section of `python/README.md`, the layout bullet of `python/AGENTS.md`) are uncommitted in the main checkout; FR-MED0 refuses them while it holds, and fails on that checkout today.
11. **Sizes** (non-test lines, `report-size`, 10 Dec; target / tripwire): Python core 3,225 (3,400 / 3,250), provider-http 1,668 (2,200 / 2,050), otel 768 (950 / 880), context 214 (320 / 260), evals 1,816 (2,000 / 1,950), governance 1,282 (1,750 / 1,550), tools 528 (650 / 600), testing 2,904 (3,050 / 2,950), ag-ui 1,336 (1,900 / 1,700); Rust core 3,764 (3,950 / 3,800), provider-http 2,256 (2,800 / 2,650), otel 952 (1,250 / 1,160), context 402 (480 / 420), evals 2,290 (2,450 / 2,350), governance 1,652 (2,300 / 2,050), tools 785 (850 / 820), testing 3,694 (3,800 / 3,720). M20 grew the reference by: core +161 (2,229 → 2,390), provider-http +47, otel +21, context +15, evals +21, governance +25, testing +6, tools about +5.
12. **Releases.** Python 0.1.0 (eleven distributions, built at `91128970`) and Rust 0.1.1 (built at `a912c290`) are published; npm is at 0.9.0. Under ADR 0023 the ports version independently before 1.0, and a break of a port's own API is a minor bump (Q7).

## Decision

### 1. Scope per language

Port M20 to every package that exists in each language, by ADR 0018's method: the reference's tests at the pin are the specification, shared fixtures generated by the reference are the oracles, and the Python and Rust gates hold.

| Package | Python | Rust | What changes |
|---|---|---|---|
| core | yes | yes | `ImagePart`, `FilePart`, `ContentPart`, `RunInput`; `UserMessage.content`; the part rules; `tool_content` and `is_tool_content`, kind `content`, outcome `attached`; `ConversationExchange.input` and the conversation input as `RunInput`; `media_tokens`, `MEDIA_TOKENS`, `request_byte_length(request, media_tokens=…)` and the same rule in the incremental count |
| provider-http | yes | yes | the three mappings; `mapping_unsupported`; the body built inside the stream, so a refusal is an `error` part with `request_sent` false and no request |
| otel | yes | yes | `{type: 'blob', modality, mime_type}` for each media part; no payload or URL; `traced` takes `RunInput` |
| context | yes | yes | redaction leaves media parts; compaction's `media_tokens` option and byte count |
| evals | yes | yes | `case_from_run` keeps a text-only input as text; the judge's text rendering; `online` takes `RunInput`; passages unchanged |
| governance | yes | yes | `encrypted` seals an `attached` outcome and a parts input; `audited_agent` takes `RunInput` |
| tools | yes | yes | `define_tool` validates and caps the `output` of tool content only |
| testing | yes | yes | the conversation store contract's case with a parts input |
| hitl, rag, models | no change | no change | they read no part and keep reading `output` |
| ag-ui, a2ui, mcp, a2a | Python only: no change for M20; `ag-ui` gains the `lugos-7hl` fix (§8) | — | `ag-ui` sends `output` only, `a2ui` makes no activity of a `content` result (ADR 0025 §7) |

Names are the reference's, in `snake_case` in both ports. Python's `run` takes `input: str | Sequence[ContentPart] | None`; Rust's takes `impl Into<RunInput>`, with `From<&str>`, `From<String>` and `From<Vec<UserPart>>`, so every existing caller of `run("…")` still compiles.

### 2. Data shapes and reading

- **One type per tag, `data` and `url` optional.** Python: one frozen dataclass each for `ImagePart` (`media_type`, `data`, `url`) and `FilePart` (with `filename`), both fields `None` when absent, read by the generic reader. Rust: `UserPart::Image(ImagePart)` and `UserPart::File(FilePart)` with `Option<String>` fields. The shape follows the JSON and the reference's two-object union without a hand-written serde or reader.
- **Reading refuses what the reference's types cannot hold.** A media part with both or neither of `data` and `url` is not one of the reference's forms, so reading it is `wire_invalid` naming the path in Python and an `Err` in Rust, under D-2; the reference itself checks no part on resume (fact 1), so this stays the existing divergence, not a new one.
- **Rust `ToolResultKind` gains `Content` and `#[non_exhaustive]`**, as `rust/AGENTS.md` asks of a public enum that grows; `ToolOutput` gains `Content`. Python's `ToolResultKind` literal gains `"content"`; `tool_content(content, output=None)` returns a branded value, as `tool_error` does.
- `ToolResult.content` is optional, omitted when absent, and written with its part tags (`TAGGED` in Python).

### 3. The part rules, hand-written, with a shared verdict fixture

Each port implements the rules of `content.ts` with what it already has: Python with `re` (the reference's base64 expression) and `urllib.parse.urlsplit` (scheme `https`, a non-empty host, no username or password); Rust with `std` only (the length, alphabet and padding of RFC 4648 §4, an `https://` prefix, a non-empty host, no `@` in the authority). No crate is added (§9). Because WHATWG parsing and these checks can disagree on edge cases, the reference writes `conformance/fixtures/media/parts.json`: each part list (the allowed and refused examples of FR-MED2 to FR-MED4, plus an upper-case scheme, `https:host` without slashes, an IPv6 host, an explicit port, a percent-encoded userinfo, an empty host, a space in the host, a fragment) with the reference's verdict: accepted, or the `LugosConfigError` message it raises (or the `tool_failed` text for tool content). Each port must give the same verdict and the same message (D-1). A case on which a port cannot agree is a divergence row with its reason, proposed in the task that finds it.

### 4. Provider mappings and the refusal

The three mappings write the reference's bodies; `conformance/fixtures/media/requests.json` holds, for each format and each input of FR-MED5, FR-MED7 and FR-MED8 (and tool content), the body the reference sent through a recording `fetch`, or its refusal (`mapping_unsupported`, status 0, not retryable, `requestSent: false`). Each port sends the same body as canonical JSON through a fake `HttpTransport`, or refuses before the transport sees a request. Python moves the mapping from `provider.py:59` into the stream; Rust makes the body closure fallible (`Result<JsonObject, ProviderError>`) and yields the `error` part. The A3 record of M20 (the `file_data` forms) is the reference's and is not reopened.

### 5. Telemetry, context, evaluation, governance, tools, testing

Each port follows ADR 0025 §4, §5, §7 and §9 as built, with the reference's fixtures as oracles: `conformance/fixtures/media/` gains the spans the reference records for the inputs of FR-MED11 (attributes only, blobs without content), the redacted and compacted messages of FR-MED12 with the trigger's `requestBytes`, the cases and judge prompts of FR-MED13, and the requests and `requestByteLength` values for `mediaTokens` 0, 2,000 and 6,000 (FR-MED18's budget cases). `encrypted` seals media like any JSON; a store sealed by the reference with media opens in both ports to the same records, and each port's opens in the reference (the `interop` stage, ADR 0021 §3).

### 6. Durable media runs across languages

The reference also writes the two media cases in the run-fixture form, under `conformance/fixtures/media/runs/{user-image,tool-content}/` (`record.json` byte-equal to `media/<case>.json`, `resume.json`, `expected.jsonl`, `final-record.json`), outside the closed `runs/` list (fact 7), so no pinned test and no count of ten changes. Each port resumes each record to the reference's events and final record; each port's run writer also writes the two records into `conformance/out/<language>/media/`, and the reference checks and resumes them in the `interop` stage (`scripts/conformance/interop.ts` gains the media folder; `interop-write.ts` and its pinned test are unchanged, since the writers are the same `test_write_runs.py` and `conformance_write_runs.rs`). The corpus does not change and keeps resuming in every language (ADR 0023 Q5).

### 7. The pin, the window and the frozen gates (Q3)

- **One window for the wave, one move at its end.** The pin stays at `311895a3` during M21, as ADR 0025 §10 says, and M20's 67 entries stay in the window. M21's own changes to covered files enter it under "M21 T…" and the maintainer's row "Maintainer: M21 approved": `typescript/packages/ag-ui/src/domain/mapping.ts` and a new `ag-ui` test (§8), `typescript/packages/provider-http/src/transport/http.ts` and `test/endpoints/redirects.test.ts` (§10, if Q4 is (a)), the size literals of `size-languages.test.ts`, `size-rust.test.ts` and `parity-wave3.test.ts` (§11), and any pinned gate test T1's plant finds. At exit the pin moves as data to the window's last commit *X* with an empty window (ADR 0020 §1, as M19 T10 did): M20's and M21's reference tests enter the spec suite, every port manifest declares *X* (`compatibility.ts --write`), and the window closes for both milestones.
- **Port tests during the window.** A Python module or Rust file that ports an M20 test is written with the reference's titles verbatim under `Ports: none`, a comment naming the reference file it will port; the move commit switches each to `Ports: <file>` and adds the parity rows, as the `lugos-t72` move did (fact 6). Entries that M20 added to existing reference files are ported in such separate modules, merged with their file's module at the move only if `check-parity` requires one module per file (T1 confirms on a plant).
- **FR-MED0 narrowed (`m20-evidence.test.ts`, not yet frozen).** T1 amends it, under the maintainer's row, as M19 narrowed FR-PRT0: an entry of a later milestone is allowed under a `Maintainer:` row; the freeze of `python/` and `rust/` against `b4e3018d` holds only until that row exists; `conformance/corpus/` stays frozen; the pin is `311895a3` or a later pin whose window holds no M20 entry; FR-MED21 keeps reading the record of `311895a3`. It is frozen at the move in its narrowed form.
- **FR-MED16 amended.** Once a port reads media, "the unchanged readers refuse" no longer describes the tree, and the ID needs a test title for ever (fact 6). The row is amended (Q3): from M21, each `*.check.ts` keeps one `FR-MED16:` test asserting that the reader fails closed on what it does not know (a record derived from each media record with a part type `audio` and a tool result kind `x`: `wire_invalid` naming the path in Python, an unknown-variant error naming `audio` or `x` in Rust, nothing resumed, no panic), and gains one M21 test asserting that the two media records read and keep their parts. Each check is rewritten in the change that makes its port read media, so `ci-local.sh all` stays green. `docs/compatibility.md`'s media bullet then says that Python 0.1.0 and Rust 0.1.1 refuse such a record (M20's evidence, recorded at T5) and that the repository's code reads it.

### 8. `lugos-7hl`: no `null` result

A run output of `null` is not "a return value" in AG-UI's schema: the reference leaves `result` out when the output is `undefined` or `null` (one condition in `mapping.ts:159`, no size change), and so does Python (`result=UNSET` when the output is `None`). New tests in both languages observe the `null` first; Python's fixture test applies the official `run_finished_with_explicit_optional_nulls` case instead of skipping it. A `patch` changeset announces the reference change.

### 9. Dependencies

None. No crate enters `Cargo.lock` and no package enters `uv.lock`; base64 syntax and URL checks are hand-written (§3). Rust core does not depend on `provider-http` for base64 (the edge does not exist and its module encodes only).

### 10. `lugos-n7x`: one outcome for a refused redirect (Q4)

Proposed (a): **align the reference on the ports.** The reference passes `redirect: 'manual'`: Node, Bun and Workers then return the 3xx itself, which the existing status mapping turns into `provider_error` with that status, not retryable, after one request; a browser returns an opaque redirect (status 0), which the reference maps to `provider_error`, status 0, `retryable: false`. Nothing follows the redirect, as today. The three languages then give one outcome, and no divergence row is needed. `redirects.test.ts` is amended through the window to assert one request, the 3xx status and `redirect: 'manual'`, plus an opaque-redirect case; Python and Rust gain the same cases through a fake transport. The behaviour has not shipped (fact 9). Alternative (b): keep the reference as is and record D-53 ("Python and Rust: a refused redirect is `provider_error` with its 3xx status, not retried; the reference cannot see it under `redirect: 'error'` and retries it as status 0"), cited in `stdlib.py` and `ureq.rs`.

### 11. Sizes (Q2)

Estimated from M20's measured growth times each port's size ratio to the reference (an inference, not a spike), and ADR 0025 §11's port estimate:

| Package | Now (target / tripwire) | Estimate | Proposed target / tripwire |
|---|---|---|---|
| Python core | 3,225 (3,400 / 3,250) | 3,400–3,460 | **3,550 / 3,500** |
| Rust core | 3,764 (3,950 / 3,800) | 3,960–4,040 | **4,150 / 4,100** |
| Rust context | 402 (480 / 420) | 430–440 | **500 / 460** |
| Rust testing | 3,694 (3,800 / 3,720) | 3,704–3,712 | unchanged; the task re-measures before writing |
| Rust evals | 2,290 (2,450 / 2,350) | 2,323–2,340 | unchanged; re-measured first |
| every other port package | within target | within its tripwire | unchanged |
| TypeScript `ag-ui`, `provider-http` | 594 / 600, 1,653 / 1,750 | +0, about +4 | unchanged |

The new tripwires are enforced by `m21-evidence.test.ts`, as FR-MED21 did for M20; the core and Rust context rows change `SIZE_TARGETS_PY`, `SIZE_TARGETS_RS`, their doc comments and `SIZE_TRIPWIRES_RS`, through the three pinned tests of fact 6. Passing a tripwire stops the task (ADR 0009); T4 and T7 re-derive their core estimate from a measured draft before passing the old tripwire.

### 12. `lugos-19v`

Committed in M21, after T1 narrows FR-MED0, from the text of the ticket (the main checkout's edits are the maintainer's coordinating session's, not taken from it), after a read-only check of what PyPI holds for the fifteen names.

## Consequences

- A Python or Rust caller sends images and PDFs in user messages and tool results, through the three formats, and resumes, seals, traces, compacts and evaluates them as a TypeScript caller does; a run interrupted in one language with media resumes in the others.
- Python's `UserMessage.content`, `ConversationExchange.input`, `RunCase.input` and Rust's `ToolResultKind` change type: the next Python and Rust releases are minor (0.2.0, ADR 0023 Q7); M21 changes no version (Q6).
- The pin moves once, at M21's exit, and M20's window closes with it; `m20-evidence.test.ts` is frozen in its narrowed form.
- The published Python 0.1.0 and Rust 0.1.1 still refuse media records; the matrix says so.
- With (a), a refused redirect fails the same way in three languages and is never retried.

## Alternatives rejected

- **Moving the pin first, then porting:** the M20 entries would enter the suite as rows the ports have not ported, and `pending` gaps fail at once since every wave's milestone is done (fact 6); it needs a gate change and two moves.
- **Two port milestones (Python, then Rust):** two moves and two windows for one wire change, with media records readable in one port only in between; the two ports share every fixture.
- **A media enum source in Rust, or a hand-written Python reader for the parts:** more lines in two cores at their tripwires for a rule the reference applies at `run()`, not at read.
- **A `base64` or `url` crate:** a new dependency for a syntax check of a few lines (`AGENTS.md`, "Ask before acting").
- **Adding the media cases to `conformance/fixtures/runs/`:** changes a pinned closed list and four case counts.
- **Dropping FR-MED16:** `check-criteria` cannot retire an ID; and a fail-closed reader is still worth a test.

## Follow-ups

- MCP and A2A media mapped to tool content, inline only; AG-UI multimodal input (ADR 0025, Follow-ups).
- The Rust protocol wave (`lugos-lpi`).
- A Python and Rust release (0.2.0) once M21 is accepted, by the maintainer.

## 13. Review dispositions

None yet.

## 14. Questions for the maintainer

- **Q1.** Approve M21 (this ADR and the specification). Recommendation: approve.
- **Q2.** The sizes of §11: Python core 3,550 / 3,500, Rust core 4,150 / 4,100, Rust context 500 / 460, the others unchanged. Recommendation: approve; T4 and T7 re-measure before passing the old tripwires.
- **Q3.** Authorise, under a row titled "Maintainer: M21 approved": the M21 window entries of §7 (the `ag-ui` fix and its test, the redirect files under Q4 (a), the three pinned size tests, and any pinned gate test T1's plant finds, each reported before it changes); FR-MED0 narrowed and FR-MED16 amended as §7 says; the reference change of `lugos-7hl`; one data-only pin move at M21's exit closing the M20 and M21 windows. Recommendation: authorise.
- **Q4.** `lugos-n7x`: (a) the reference refuses a redirect as the ports do (`redirect: 'manual'`, the 3xx status, not retried; an opaque redirect status 0, not retried), or (b) a divergence row D-53 with the reference unchanged. Recommendation: (a), since the behaviour has not shipped, a redirect does not change on retry, and one outcome needs no divergence.
- **Q5.** `lugos-19v` lands in M21 as written in the ticket, after a read-only check of PyPI. Recommendation: yes.
- **Q6.** Versions: M21 changes none; the next Python and Rust releases are 0.2.0 (minor, for the type changes of §2), published by you. Recommendation: yes.

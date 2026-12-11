# M22 — first tests observed red (FR-RPP16)

Each criterion's first test is written before the code it drives, and run while that code does
not exist yet or is a stub returning an empty value (or, for a rule that already holds, a mutant
that drops it), so that it fails on its own assertion. Each row is written before the code, but
where its section says otherwise: T5's reds were observed against a stub put in place of a draft
written before the tests (its section says how), and some first reds were a setup failure rather
than the criterion's own assertion, which T9 re-observed with a mutant (dated notes below each
section, and the T9 section).
`scripts/test/m22-evidence.test.ts` (`FR-RPP16:`) checks that each row names a criterion of M22 in
one of its languages (`gates` for a gate test under `scripts/test/`, `rust` for a crate's test), a
first test that exists and carries the criterion's ID, its base commit and its first failing
assertion; once M22 is in exit, it also checks that every criterion has a row in each of its
languages. A criterion whose first red came in two tasks may have one row per task.

## Gates (T1, `lugos-lpi.3.1`)

The window, the bounded freezes, the parity check and size report of Rust's wave 4, the
dependency rules and this record's reader (ADR 0027 §7, §8 and §10). The gate tests run with `bun
test <file>` in the pinned Bun image; the base is the commit the task started from.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-RPP0 | gates | `scripts/test/m22-evidence.test.ts` (`FR-RPP0:`) | `windowProblems`, `treeProblems`, `lockProblems`, `exitProblems` and `movedProblems` of the test as stubs (`[]`) | `33a1867b` | `toEqual` on the planted window (an M22 entry under an agent's row, one on `pin-window.test.ts`, an M23 and an M21 entry): `[]` against the four problems naming each file and rule |
| FR-RPP1 | gates | `scripts/test/parity-rust-wave4.test.ts` (`FR-RPP1:`) | `RUST_WAVE_4`, `presentRustWave4` and `languageWave4Status` in `scripts/lib/parity.ts` as stubs (`[]`, `[]`, M19's status) | `33a1867b` | `toEqual` on `RUST_WAVE_4`: `[]` against `['mcp', 'a2a']` |
| FR-RPP1 | gates | `scripts/test/m21-evidence.test.ts` (`FR-RPP1:`, in FR-PMD15) | FR-PMD15 as M21 left it: every `pending` gap a problem (the narrowing mutated off) | `33a1867b` | `toEqual` on the real maps: `[]` against one "is pending" problem per entry of the Rust map's `mcp` and `a2a` rows, the 55 `pending T4` and `pending T5` gaps T1 writes |
| FR-RPP2 | gates | `scripts/test/parity-rust-wave4.test.ts` (`FR-RPP2:`) | `waveThresholds` without its `packages` parameter (a stub that ignored it); the targets and tripwires of ADR 0027 §8 in `scripts/lib/size-languages.ts` | `33a1867b` | `toEqual` on the planted rows' problems: `['mcp: 89 of 100 counted usage entries ported']` against the same with the `a2ui` row's pending, usage and share problems; then `toMatchObject` on `SIZE_TARGETS_RS`: `{ core: 4230, mcp: 1600, a2a: 1250 }` against core 4,200 and no wave-4 key |
| FR-RPP3 | gates | `scripts/test/m22-evidence.test.ts` (`FR-RPP3:`) | the `rust` keys of `@lugos/mcp` and `@lugos/a2a` in `dependency-graph.json` | `33a1867b` | `toEqual` on `@lugos/mcp`'s `rust` key: `[]` against `['serde', 'serde_json', 'futures']` |
| FR-RPP15 | gates | `scripts/test/readme-rust.test.ts` (`FR-RPP15:`) | `installProblems` without its Rust wave-4 branch (the branch mutated off) | `33a1867b` | `toEqual` on the planted `lugos-mcp` README that installs from the repository: `[]` against "the install section has no cargo add lugos-mcp" and "says TBD, not published or working names" |
| FR-RPP16 | gates | `scripts/test/m22-evidence.test.ts` (`FR-RPP16:`) | this record, and `recordRows` and `recordProblems` of the test as stubs (`[]`) | `33a1867b` | `toBe` on the record's existence: `false` against `true` |

The throwaway plant of A2 (a placeholder `rust/mcp` crate with its member, lock entry, licences,
README and one test; the Rust map's `mcp` and `a2a` rows rewritten as `pending T4` and `pending T5`
rows; `RS_COVERED`, the sizes, the graph keys and M22's status in the libraries), run in a scratch
worktree with `scripts/ci-local.sh install`, then `test-bun`, `rs-check` and `rs-test`, turned red
exactly the ten pinned gate tests of ADR 0027 §7, each on its old literal: `rust-test.test.ts`
(`RS_COVERED` without `mcp`), `size-rust.test.ts` (core 4,200 and no wave-4 key),
`rust-workspace.test.ts` (members with `lugos-mcp`), `readme-rust.test.ts` (eleven members, and the
placeholder's install from the repository), `m21-evidence.test.ts` (FR-PMD15: the pending rows;
FR-PMD16: core 4,200 against 4,230), `m19-evidence.test.ts` (FR-PRO0: no `out-of-scope` row for
`packages/mcp`), `parity.test.ts` and `parity-wave3.test.ts` (their `packages/mcp` anchor; the
wave-3 test also its exact `SIZE_TRIPWIRES_RS`), `parity-wave4.test.ts` (`languageWaveOf(…, 'rust')`
of an `mcp` file) and `sbom-ports.test.ts` (twelve members). Outside the pin record, the plant also
turned red `rust-readme-status.test.ts` (`rust/README.md`'s install section says every crate is on
crates.io), `check-api` (no `rust/api/mcp.txt`), which T4 and T5 change with their crates; `rs-test`
passed. Each of the ten was then amended through the window under "Maintainer: M22 approved".
FR-PMD16's measured check, narrowed, was observed red with the narrowing mutated off: the planted
`lugos-mcp` at 1,451 lines gave "rust/mcp: no M21 tripwire" instead of its tripwire of 1,450.

## The HTTP transport in the core (T3, `lugos-lpi.3.3`)

The transport moved to `lugos-core` and re-exported by `lugos-provider-http` (ADR 0027 §2, Q2).
The crates' tests run with `cargo test --offline --locked -p <crate> --test <file>` in the Rust
1.85.1 image. Before the move, the core held a stub: a copy of the four items, distinct from
provider-http's, whose `HttpResponse` `Debug` wrote no field.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-RPP4 | rust | `rust/provider-http/tests/unit_transport_path.rs` (`FR-RPP4:`, `fr_rpp4_both_paths_name_one_trait`) | the move: `lugos_core`'s four items a stub copy, provider-http's own items still in `transport/http.rs` | `1ad8816f` | `assert_eq!` on `TypeId::of::<dyn lugos_core::HttpTransport>()` against `TypeId::of::<dyn lugos_provider_http::HttpTransport>()`: two different ids; then, against the same stub, `fr_rpp4_a_transport_of_either_path_drives_the_provider` did not compile (E0277: `Scripted` does not implement `lugos_core::HttpTransport`, `CoreSide` not `lugos_provider_http::HttpTransport`; E0308: `Arc<dyn lugos_core::HttpTransport>` where `Arc<dyn lugos_provider_http::HttpTransport>` is expected); the core's `rust/core/tests/unit_http_port.rs` (`FR-RPP4:`) failed its `assert_eq!` on the response's `Debug`: `"HttpResponse { .. }"` against `"HttpResponse { status: 200, headers: [(\"content-type\", \"text/plain\")], .. }"` |

## The URL fixture (T2, `lugos-lpi.3.2`)

The oracle of the Rust ports' URL readers (ADR 0027 §5 and §11, D-55):
`conformance/fixtures/urls/urls.json`, written by `scripts/conformance/urls.ts` from the
reference's `connectMcp` and `connectA2a`. The test ran with `bun test
scripts/test/conformance/urls.test.ts` in the pinned Bun image, before the fixture was written and
with the generator's functions as stubs.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-RPP5 | gates | `scripts/test/conformance/urls.test.ts` (`FR-RPP5:`) | the fixture, and `urlsFile`, `urlsProblems` and `d55Classes` of `scripts/conformance/urls.ts` as stubs (no case, `[]`, `[]`) | `1ad8816f` | `toBe` on the fixture's existence: `false` against `true`; the other three tests failed on `toContain` (`http://[0:0:0:0:0:0:0:1]:8080/mcp` in `[]`), `toBeDefined` (`http://bücher.de/`) and, for the planted case, a `TypeError` on the missing case; that last test was then observed red on its assertion with the real cases and `urlsProblems` mutated to return `[]`: `toEqual` of `[]` against the three problems naming the planted cases "an IPv4 address in two parts" (parse), "an invalid Punycode host" (mcp) and "an http URL with its default port" (a2a endpoint) |

## FR-GOV28's assertion (T1b, `lugos-1kj`)

FR-GOV28 is M14's criterion, not M22's, so its evidence stays outside the criterion tables that
`m22-evidence` reads. Its example `typescript/examples/governed-run/governed-run.test.ts` asserted
`expect(raw).not.toContain('4711')` on the JSON text of the inner stores, whose sealed values hold a
random base64url IV and ciphertext that may spell `4711` by chance (roughly once in ten thousand
runs, for the 1,500 or so base64url characters a run stores). The new assertion reads the same records
through `clearText`, a helper of the test that reduces each sealed envelope `{ v: 1, kid, iv, ct }`,
as an object or as its JSON text, to its key id, and leaves every other value as stored:
`expect(clearText(stored)).not.toContain('4711')` (with `CANARY`, and `run-1` and
`{"kid":"acme-1"}` still present). Each plant was run with `bun test` on that file (the pinned Bun
1.4.5), on base `1ad8816f`, and removed; the change is to the test alone.

| Plant | Assertion | Result |
|---|---|---|
| The stored text with `4711` written at the start of the first ciphertext (`"ct":"4711…`), the value itself sealed | the old `expect(raw).not.toContain('4711')` | red: `Expected to not contain: "4711"`, on ciphertext alone |
| The approval's sealed `input` replaced by `{ order: '4711' }` in clear | the new `expect(clear).not.toContain('4711')` | red: `Expected to not contain: "4711"` |
| The approval's sealed `requestReason` replaced by the JSON text `{"order":"4711"}` in clear | the new assertion | red: `Expected to not contain: "4711"` |
| The approval's `input` envelope with `4711` at the start of its IV and its ciphertext, and its `requestReason` envelope (JSON text) with `4711` at the start of its ciphertext | the new assertion | green: 1 pass |
| None (the run as it is) | the new assertion | green: 1 pass, 19 `expect()` calls |

## The MCP client in Rust (T4, `lugos-lpi.3.4`)

`lugos-mcp` (ADR 0027 §3 and §5). The tests ran with `cargo test --offline --locked -p lugos-mcp
--test <file>` in the Rust 1.85.1 image, against a stub crate: the crate registered (member, lock
entry, manifest, licences), its public types declared, a placeholder README, and `connect_mcp`
returning an empty connection without sending anything. Each test was then turned green by the
code, the README and the registrations of the same commit.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-RPP5 | rust | `rust/mcp/tests/conformance_urls.rs` (`FR-RPP5:`, `fr_rpp5_the_reference_url_cases`) | the URL reader (`domain/url.rs`) and the connection | `a8dc14ed` | `assert_eq!` on the wrong cases: all 65 cases of `urls.json` (for example "an https URL" gives `{"code":null,"sent":[]}`, not `{"accepted":true}`) against `[]` |
| FR-RPP6 | rust | `rust/mcp/tests/conformance_scenarios.rs` (`FR-RPP6:`, `fr_rpp6_the_scenarios_replayed`) | the wire, the listing and the tool calls | `a8dc14ed` | `assert_eq!` on the requests sent for `tools_call`: `[]` against the three recorded requests (`server/discover`, `tools/list`, `tools/call`) |
| FR-RPP7 | rust | `rust/mcp/tests/acceptance_failures.rs` (`FR-RPP7:`, `fr_rpp7_what_connect_mcp_cannot_use`, `fr_rpp7_a_tool_call_aborted_in_flight`) | the failure mappings and the abort race | `a8dc14ed` | `assert_eq!` on the code of a connection whose transport fails: `None` against `Some("mcp_unavailable")`; the abort test failed its `assert!` that the `tools/call` request is in flight (nothing was sent) |
| FR-RPP8 | rust | `rust/mcp/tests/acceptance_listing.rs` (`FR-RPP8:`, `fr_rpp8_the_listed_tools`) | the listing, effects, names and pagination | `a8dc14ed` | `assert_eq!` on the listed names and effects: `[]` against `[("shop_lookup", Read), ("shop_count", Read), ("shop_restock", External)]` |
| FR-RPP11 | rust | `rust/mcp/tests/conformance_resume.rs` (`FR-RPP11:`, `fr_rpp11_the_reference_run_resumed`) | the rounds and the retry with `requestState` | `a8dc14ed` | `assert_eq!` on the requests the resume sent: `[]` against the three of `outgoing.json`, the retry carrying `requestState` `request-state-canary-5f1c` |
| FR-RPP12 | rust | `rust/mcp/tests/unit_errors.rs` (`FR-RPP12:`, `fr_rpp12_errors_and_the_planted_token`) | `McpError`'s codes, names and messages at each failure | `a8dc14ed` | `assert_eq!` on the code and name of a connection whose transport fails: `None` against `Some(("mcp_unavailable", "LugosError"))` |
| FR-RPP13 | rust | `rust/mcp/tests/unit_send.rs` (`FR-RPP13:`, `fr_rpp13_every_public_future_is_send`) | the futures run on another thread: the connection and a tool call | `a8dc14ed` | `assert_eq!` on the tools listed by a connection driven on another thread: `[]` against `["echo"]` (the compile-time `Send` assertions held on the stub) |
| FR-RPP15 | rust | `rust/mcp/tests/unit_readme.rs` (`FR-RPP15:`, `fr_rpp15_the_readme_says_what_a_reader_must_know`) | the README: status line, install from the repository, the redirect and abort notes | `a8dc14ed` | `assert!` that the status line says "not published": the placeholder README had no status line (`""`); against the same placeholder, `readme-rust.test.ts` (FR-LANG41) and `rust-readme-status.test.ts` failed on `rust/mcp/README.md` |

Re-observed in T9 (2026-12-11): FR-RPP13's `Send` property, which held on the stub, was observed
failing with a mutant `connect_mcp` holding an `Rc<()>` across the `await` of its listing: the
compile-time assertion `send(connect_mcp(…))` of `rust/mcp/tests/unit_send.rs` failed with E0277,
`` `Rc<()>` cannot be sent between threads safely ``; the mutant was then removed.

FR-RPP2's case in `scripts/test/parity-rust-wave4.test.ts` (T1's gate) read the real Rust map and
failed once this task flipped the `mcp` rows: `toContain` of `conformance/parity/rust.md: wave 4:
mcp: 0 of 18 counted usage entries ported`, against problems for ported rows that no module
carried. Corrected here, with the coordinator's approval (decisions, "(agent) M22 T4"): the case
plants a copy of the map with the `mcp` and `a2a` rows reset to pending; with the copy left
unreset it fails again on the same assertion, so it is not vacuous.

## The A2A client (T5, `lugos-lpi.3.5`)

`lugos-a2a` (ADR 0027 §4 and §5, D-55). The crate's tests ran with `cargo test --offline --locked
-p lugos-a2a --test <file>` in the Rust 1.85.1 image. A first draft of the crate was written in
this session before the tests (the session was interrupted and resumed), so the reds were
observed against a stub put in its place: `connect_a2a` returning
`Err(A2aError::Unavailable(String::new()))` before reading anything, the URL reader's `read`
refusing every string (`Refused::Invalid`), and the README's install line removed, the draft kept
aside unchanged and restored once every row below was red. FR-RPP13's rule held already, so it ran
against a mutant: `connect_a2a` holding an `Rc` across an `await`.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-RPP5 | rust | `rust/a2a/tests/conformance_urls.rs` (`FR-RPP5:`, `urls_as_the_reference`) | `connect_a2a` and the URL reader's `read` as stubs | `a8dc14ed` | `assert_eq!` on the first case's `agent` verdict: `{"refused": "a2a_unavailable"}` against `{"accepted": true}`; `parts_urls_as_the_core` failed its `assert_eq!` on the first accepted URL of `parts.json`: `false` against `true` |
| FR-RPP9 | rust | `rust/a2a/tests/conformance_exchanges.rs` (`FR-RPP9:`, `replays_every_exchange`) | `connect_a2a` as a stub | `a8dc14ed` | `expect("connected")` on the first exchange's connection: `Unavailable("")` |
| FR-RPP10 | rust | `rust/a2a/tests/acceptance_boundaries.rs` (`FR-RPP10:`, `refusals`) | `connect_a2a` as a stub | `a8dc14ed` | `assert_eq!` on the requests of the card without a JSON-RPC interface: `[]` against `[("GET", "http://agent.test/.well-known/agent-card.json")]`; `dropped_redirect_and_exact_ids` failed its `assert!` that the 3xx's unread body was dropped |
| FR-RPP11 | rust | `rust/a2a/tests/conformance_resume.rs` (`FR-RPP11:`, `resumes_the_reference_run`) | `connect_a2a` as a stub | `a8dc14ed` | `expect("connected")` on the second process's connection: `Unavailable("")` |
| FR-RPP12 | rust | `rust/a2a/tests/unit_errors.rs` (`FR-RPP12:`, `codes_names_and_no_header_value`) | `connect_a2a` as a stub | `a8dc14ed` | `assert_eq!` on the 3xx card's `(code, name, message)`: `("a2a_unavailable", "LugosError", "")` against the reference's message naming the redirect |
| FR-RPP13 | rust | `rust/a2a/tests/unit_api.rs` (`FR-RPP13:`, `every_public_future_is_send`) | a mutant `connect_a2a` holding an `Rc<()>` across an `await` | `a8dc14ed` | the compile-time assertion `send(connect_a2a(options))`: E0277, `` `Rc<()>` cannot be sent between threads safely `` |
| FR-RPP14 | rust | `rust/a2a/tests/unit_wire.rs` (`FR-RPP14:`, `replies_the_sdk_refuses`) | `connect_a2a` as a stub; before this test, `src/domain/jsonrpc.rs` was covered at 70.7 % of lines and 58.5 % of regions (the crate at 95.8 % and 91.3 %) | `a8dc14ed` | `expect("connected")` in `support::connect_with`: `Unavailable("")` |
| FR-RPP15 | rust | `rust/a2a/tests/unit_api.rs` (`FR-RPP15:`, `the_readme_is_the_documentation`) | the README's install line (`cargo add --git https://github.com/belenos-org/lugos lugos-a2a`) | `a8dc14ed` | `assert!` that the install section installs from the repository: the section without the line |

Re-observed in T9 (2026-12-11): the first reds of FR-RPP9, FR-RPP11 and FR-RPP14 above were the
setup `expect("connected")` against the stub's `Unavailable("")`, not the criterion's own
assertion. Each was observed again on its assertion with a mutant of the code, run with `cargo test
--offline --locked -p lugos-a2a --test <file>` in the Rust 1.85.1 image and removed: FR-RPP9's
`replays_every_exchange` failed its `assert_eq!` on the first exchange's requests
(`conformance_exchanges.rs:139`) with the `SendMessage` body's `configuration` mutated to `{"x":1}`;
FR-RPP11's `resumes_the_reference_run` failed its `assert_eq!` on the outgoing requests
(`conformance_resume.rs:187`) with the retry's `taskId` mutated to `<taskId>-other`; FR-RPP14's
`replies_the_sdk_refuses` failed its `assert_eq!` on the `-32001` text
(`TaskMissingError: No.` against `TaskNotFoundError: No.`) with that error name mutated.

## The documents (T6, `lugos-lpi.3.6`)

`rust/README.md`, `rust/AGENTS.md`, the Rust sections of the MCP and A2A guides and the crate
READMEs (FR-RPP15). The crate READMEs' own checks were T4's and T5's; T6 adds the check of
`rust/README.md` and the guides, which no test read. It ran with `bun test
scripts/test/m22-evidence.test.ts -t FR-RPP15` in the pinned Bun image, before the documents
changed.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-RPP15 | gates | `scripts/test/m22-evidence.test.ts` (`FR-RPP15:`) | the guides' Rust sections, `rust/README.md`'s abort note for the MCP tool call, and its non-goal still saying that protocols (other than MCP and A2A) have no Rust implementation | `699d0336` | `toEqual` on the real documents' problems: `[]` against "rust/README.md: says that protocols have no Rust implementation", "rust/README.md: the abort note does not cover the MCP tool call", "docs/guides/mcp.md: no Rust section" and "docs/guides/a2a.md: no Rust section" |

## Exit evidence (T7, `lugos-lpi.3.7`)

FR-RPP13's gate half: the crates' own tests (T4, T5) prove that every public future is `Send`;
`check-usage` and `check-api --rust` ran on the crates from their first commit, but no gate test
carried FR-RPP13, so its seam `m22-evidence.test.ts` gained one. It ran with `bun test
scripts/test/m22-evidence.test.ts -t FR-RPP13` in the pinned Bun image, with the test's
`apiProblems` as a stub returning `[]` before its body was written.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-RPP13 | gates | `scripts/test/m22-evidence.test.ts` (`FR-RPP13:`) | `apiProblems` of the test as a stub (`[]`): each protocol crate's snapshot, its re-exported items read by `checkRustUsage`, the four moved items in `rust/api/core.txt` and their re-exports in `rust/api/provider-http.txt` | `973cf3fe` | `toEqual` on the planted tree (an `McpUnused` no usage test uses, no `rust/api/a2a.txt`, core and provider-http snapshots without `HttpTransport`): `[]` against the four problems naming each |

FR-RPP14 has one row, `lugos-a2a`'s (T5). `lugos-mcp`'s coverage is held by `rs-test` on 1.85.1,
with `mcp` in `RS_COVERED` from the commit that created the crate (T4), and has passed its
thresholds (90 % of lines, 85 % of regions) at every M22 commit since; no first red of it was
observed, because no test was written to raise it, so none is recorded here. The record holds
what was observed, nothing reconstructed.

With M22's status set to *in exit*, `FR-RPP16:` failed before the row above was written, on its
`toEqual`: `[]` against `docs/context/usage/m22-red-evidence.md: no row for FR-RPP13 (gates)`, the
only criterion and language without a row; with it, the record is complete.

## The findings of the independent judgment (T9, `lugos-lpi.3.9`)

The fixes of M22's independent judgment (T8): F1, S1 to S4, S6, S8, N1, N3 and N7 change code or
tests, each test observed red on its assertion before the code. The crates' tests ran with `cargo
test --offline --locked -p <crate> --test <file>` in the Rust 1.85.1 image; the URL fixture was
regenerated with `bun scripts/conformance/generate.ts` in the pinned Bun image (65 to 77 cases), and
the reference's texts quoted below were read by running the built reference on the same replies.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-RPP7 | rust | `rust/mcp/tests/acceptance_aborts_and_carries.rs` (`FR-RPP7:`, `fr_rpp7_an_aborted_signal_sends_nothing`, `fr_rpp7_a_tool_call_after_close_sends_nothing`, `fr_rpp7_a_round_lugos_cannot_have_written`) | F1: no check of the signal before a round's `tools/call`; S6: the SDK's "Not connected" after `close()`; S1: a carry's round read with a saturating cast and `round + 1` | `b41b32e5` | `assert_eq!` on the pre-aborted tool call: `[{"type":"text","text":"ok"}]` (one `tools/call` sent) against `tool_failed` "the tool call was aborted"; on the call after `close()`: "the MCP connection is closed" against "Not connected"; the round `1e20` panicked with "attempt to add with overflow" (`rounds.rs:121`), then, with the limit compared as `round >= max_rounds`, failed its `assert_eq!`: the round-limit text against "the MCP call’s carry is not one lugos wrote"; with a guard before the `select` only, the signal fired during the first round failed its `assert_eq!`: "the MCP server asked for input more than 10 times" against "the tool call was aborted" (the guard then moved before each round) |
| FR-RPP11 | rust | `rust/a2a/tests/acceptance_carried_rounds.rs` (`FR-RPP11:`, `fr_rpp11_a_round_that_does_not_fit`) | S1: a carry's round of `1e20` saturated to `u64::MAX`, and `round + 1` in the round limit | `b41b32e5` | `assert_eq!` on the round `1e20`: "the remote agent weather: Error: HTTP error for SendMessage! Status: 404…" (the message was sent) against "the A2A call’s carry is not one lugos wrote"; with the round refused, the round `u64::MAX` panicked with "attempt to add with overflow" (`reply.rs:86`) before the limit compared `round >= max_rounds` |
| FR-RPP5 | rust | `rust/mcp/tests/conformance_urls.rs` (`FR-RPP5:`, `fr_rpp5_the_reference_url_cases`) | S2: `http://[::1]80/mcp` accepted; S3: the URL sent as given, not as WHATWG serialises it; S4: the probe's failure without the SDK's prefix (the test now compares `sent` and the message with the fixture's `reference`) | `b41b32e5` | `assert_eq!` on the wrong cases: 40 problems against `[]`, among them "an IPv6 address and a port without its colon" accepted, "an IPv4 address in hexadecimal parts" sent as `http://0x7f.0.0.1/mcp`, not `http://127.0.0.1/mcp`, "a dot-dot segment" sent as `https://agent.test/a/../`, not `https://agent.test/`; then, with the userinfo cases added, "code points the userinfo encodes" sent as `https://us er:p@ss:w@…`, not `https://us%20er:p%40ss%3Aw@…` |
| FR-RPP5 | rust | `rust/a2a/tests/conformance_urls.rs` (`FR-RPP5:`, `urls_as_the_reference`) | S2: `http://[::1]80/mcp` accepted; S3: the path, the query, the fragment and the userinfo kept as written | `b41b32e5` | `assert_eq!` on "an IPv6 address and a port without its colon agent": `{"accepted":true}` against `{"refused":"config_invalid"}`; then on "code points the userinfo encodes agent": the card URL with the userinfo as written against `https://us%20er:p%40ss%3Aw@agent.test/a2a/.well-known/agent-card.json`; the path rule, observed with T8's path code as a mutant, failed on "a dot-dot segment agent": `https://agent.test/a/../.well-known/agent-card.json` against `https://agent.test/.well-known/agent-card.json` |
| FR-RPP7 | rust | `rust/mcp/tests/acceptance_failures.rs` (`FR-RPP7:`, `fr_rpp7_what_connect_mcp_cannot_use`) | S4: the SDK's prefix of a failed discovery probe, `Version negotiation probe failed: ` | `b41b32e5` | `assert_eq!` on the unreachable server's message: "MCP server http://tools.test/mcp: connection refused" against "MCP server http://tools.test/mcp: Version negotiation probe failed: connection refused" |
| FR-RPP12 | rust | `rust/mcp/tests/unit_errors.rs` (`FR-RPP12:`, `fr_rpp12_errors_and_the_planted_token`) | S4: as above | `b41b32e5` | `assert_eq!` on the `Display`: "mcp_unavailable: MCP server http://tools.test/mcp: connection refused" against the same with the SDK's prefix |
| FR-RPP7 | rust | `rust/mcp/tests/unit_event_stream_lines.rs` (`FR-RPP7:`, `fr_rpp7_a_crlf_split_between_chunks`) | N7: a CR ending one chunk and the LF beginning the next read as two line ends | `b41b32e5` | `assert_eq!` on the tool call's output: `tool_failed` "the MCP server sent an event that is not JSON: EOF while parsing a value at line 1 column 69" against `[{"type":"text","text":"whole"}]` (observed again with the fix mutated off once the test's result gained its `resultType`) |
| FR-RPP11 | rust | `rust/mcp/tests/unit_question_order.rs` (`FR-RPP11:`, `fr_rpp11_questions_in_utf16_order`) | N3: the questions in the map's order (UTF-8 byte order), not the reference's `sort()` (UTF-16 code units) | `b41b32e5` | `assert_eq!` on the first question asked: "Second?" (the key `｡`) against "First?" (the key `😀`), observed with the explicit sort mutated off |
| FR-RPP12 | rust | `rust/a2a/tests/unit_wire.rs` (`FR-RPP12:`, `the_sdk_texts_of_odd_replies`) | N1: a JSON-RPC error message absent, `null`, an object or an array, and an error body's `jsonrpc` of `""` or `0`, read otherwise than the SDK | `b41b32e5` | `assert_eq!` on an error without a message: "TaskNotFoundError: undefined" against the SDK's "TaskNotFoundError: An unexpected error occurred."; `replies_the_sdk_refuses` failed on its object message: `TaskNotFoundError: {"why":1}` against "TaskNotFoundError: [object Object]" |
| FR-RPP15 | rust | `rust/mcp/tests/unit_guide.rs` (`FR-RPP15:`, `fr_rpp15_the_guide_block_compiles`) | S8: no check compiled the guide's Rust block | `b41b32e5` | written green with the block; observed red both ways and restored: the guide's `connection.close()` edited to `connection.shut()` failed the `assert_eq!` of the two blocks, and the compiled copy edited the same way failed to build (E0599, no method `shut` on `McpConnection`) |
| FR-RPP15 | rust | `rust/a2a/tests/unit_guide.rs` (`FR-RPP15:`, `fr_rpp15_the_guide_block_compiles`) | S8: as above, for the A2A guide | `b41b32e5` | written green with the block, the same file as the MCP one but for its guide and credential function |

Outside M22's criteria, the same findings changed two tests whose titles carry earlier criteria:

| Finding | Test | What was missing | Base | First failing assertion |
|---|---|---|---|---|
| S2 | `rust/core/tests/conformance_media_urls.rs` (`FR-PMD3:`, `https_urls_as_the_reference_parses_them`), new: the media rule on the `https:` cases of `urls.json` without a userinfo or a D-54 or D-55 host, against the reference's `URL.canParse`. `media/parts.json` does not gain the case, since `python/core/tests/conformance/test_media_parts.py` counts its cases and M22 changes no Python file | the core's media rule accepted digits after an IPv6 address's bracket without a colon | `b41b32e5` | `assert_eq!` on the wrong cases: `["\"https://[::1]443/a.png\": accepted true, canParse false"]` against `[]`, the one wrong case of the 27 read |
| S4 | `rust/mcp/tests/usage_handle_an_unavailable_server.rs` (`fr_mcp9_an_unavailable_server`) | as in FR-RPP7 above | `b41b32e5` | `assert_eq!` on the message: "MCP server http://mcp.test/mcp: getaddrinfo ENOTFOUND mcp.test" against the same with the SDK's prefix |

S6's other tightenings change assertions only, with the texts the reference gives (read by running
it on the same cards and options) or the texts D-50 and the code document: the A2A card refusals
(no JSON-RPC interface, protocol version 2.0 or 0.3, a JSON array, no name, no
`supportedInterfaces`, a relative URL), the endpoint on an unlisted origin, the `origins` entries
that are not origins, `maxRounds` 0, the agent URL `agent.test` and the reserved headers
(`acceptance_boundaries.rs`, `acceptance_connect.rs`), the redirect answering `SendMessage` (D-50's
text), the already-aborted A2A tool call (lugos's text: a Rust signal has no reason, D-3), and the
MCP approved answer without content ("the answer does not fit the form: content must be an
object"); each passed at once, as the judgment expected (the code's texts already matched).


# M22 — first tests observed red (FR-RPP16)

Each criterion's first test is written before the code it drives, and run while that code does
not exist yet or is a stub returning an empty value (or, for a rule that already holds, a mutant
that drops it), so that it fails on its own assertion. Each row is written before the code.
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

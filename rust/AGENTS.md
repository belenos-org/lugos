# AGENTS.md — rust

Rules for the Rust implementation under `rust/`, on top of the [root contract](../AGENTS.md). They come from [ADR 0018](../docs/decisions/0018-multi-language-ports.md) (sections 2 to 9 and 11). The TypeScript packages under `typescript/packages/` are the reference, and their tests at the spec pin are the specification.

## Layout

- `rust/` is a Cargo workspace (`Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml` pinning 1.85.1 with `rustfmt`, `clippy` and `llvm-tools`, `clippy.toml`). Each folder mirrors a folder of `typescript/packages/` and holds one crate: `core/`, `testing/`, `provider-http/`, `tools/` (wave 1), `hitl/`, `rag/`, `evals/` and `otel/` (wave 2), then `context/`, `models/` and `governance/` (wave 3, M18).
- A crate has `Cargo.toml` with `edition = "2024"`, `rust-version = "1.85"` and `license = "CECILL-C"` written literally (the workspace root states the licence in `[workspace.package]` too), `LICENSE` and `LICENSE.fr` (byte-identical copies of the root ones), `src/lib.rs` and `tests/`. `lib.rs` starts with `#![forbid(unsafe_code)]` and `#![deny(missing_docs)]`.
- Layers keep the reference's names as private modules (`domain`, `ports`, `runtime`; `mapping`, `transport` in the provider); `lib.rs` re-exports the public API with `pub use`, and nothing else is public, but two `#[doc(hidden)]` modules that are not API: `lugos-core`'s `machine`, the pure state machine, reachable for the tests shared with the reference and their property cases, and `lugos-provider-http`'s `internal`, the hand-written transport pieces (SSE, base64, multipart, base-URL joining, the retrying post), reachable for their implementation tests.
- The eleven crates are published on crates.io as `lugos-<name>`, version 0.1.1 (9 Dec; 0.1.0 is yanked; decisions, 9 Dec, "Rust 0.1.1 published on crates.io"). The code in this repository is ahead of 0.1.1 until the next release, and each README's status line says so; `scripts/test/rust-readme-status.test.ts` checks those lines against `RELEASES` in `scripts/lib/corpus.ts`. Only the maintainer publishes, from his machine ([docs/releasing.md](../docs/releasing.md#rust-cratesio)).

## The shared contract

- **JSON forms are the reference's**, through serde: an enum is `#[serde(tag = "type")]`, each variant renamed to its tag, fields `camelCase`, optional fields `#[serde(default, skip_serializing_if = "Option::is_none")]`, unknown fields ignored, JSON values as `serde_json::Value`. Names inside Rust are `snake_case` (`run_id`, `RunStarted`).
- **Absent is not `null`.** Where the reference tells them apart (ADR 0018, section 3), a field is `Option<Value>` read with a deserializer that maps a present `null` to `Some(Value::Null)`; an absent field is `None`.
- **Reading JSON** that is not one of the reference's forms (an unknown `type`, a malformed field) is an `Err` (divergence D-2).
- **Canonical JSON** (`lugos_testing::canonical`) is the comparison across languages; it must equal `conformance/fixtures/jcs.json` byte for byte. `serde_json` is built with `float_roundtrip`, so a number reads as the double ECMAScript reads.
- Public enums that will grow and option structs are `#[non_exhaustive]`; option structs implement `Default`, and callers start from `default()` and assign fields. A run is a `futures` `Stream` of `AgentEvent` with an awaitable result; no async runtime, no `unwrap`, `expect` or `panic!` outside tests.

## Dependencies

- **Only** `serde` (with `derive`) 1.0.229, `serde_json` 1.0.154 and `futures` 0.3.34 without default features (`std`; `executor` for tests), `regex` 1.13.2 (`lugos-testing`, `lugos-evals`) and `unicode-normalization` 0.1.25 (`lugos-testing`, `lugos-rag`), and `aes-gcm` 0.11.1 without default features (`aes`, `alloc`, `getrandom`; `lugos-governance` only, named by `runtime/cipher.rs` alone: ADR 0021, section 6), locked at those versions by `Cargo.lock` and required in `[workspace.dependencies]` with a semver bound that starts at them (never `=`: a published crate that names one exact version breaks when it is yanked; ADR 0018 §11, amended on 2026-12-09; `rs-pack` refuses it), and lugos's own crates along `dependency-graph.json`, whose `rust` key lists the crates each package may use. `aes-gcm`'s tree is the 22 crates ADR 0021 lists, `getrandom` held at 0.4.3 (`cargo update -p getrandom --precise 0.4.3`). Any other crate, or a new crate in `Cargo.lock`, needs the maintainer's yes (ADR 0018, section 11).
- No `std::net` anywhere (`clippy.toml`, then the text scan of `check-deps`). The caller brings the HTTP transport.

## Tests

- Integration tests under each crate's `tests/`, named `acceptance_*.rs`, `unit_*.rs`, `usage_*.rs` and `conformance_*.rs`; shared doubles in `tests/support/mod.rs`. Unit tests inside `src/` only in files named `tests.rs`. Every test is driven by `futures::executor::block_on`.
- **Traceability.** A test file that ports reference tests starts with `//! Ports: <reference file>`, and each `#[test]` function's first `///` paragraph is the reference entry's title, verbatim, wrapped over lines if needed (`check-parity` joins them). A file with no reference counterpart says `//! Ports: none`; a title there starts with a criterion ID only when the test carries that criterion's *then* clause (`check-criteria` reads it for M15).
- Fixtures are read in place from `conformance/` (through `env!("CARGO_MANIFEST_DIR")`), never copied. Expected values come from the reference's fixtures and tests, never from the code under test.
- Coverage: `lugos-core`, `lugos-tools`, `lugos-hitl`, `lugos-rag`, `lugos-evals`, `lugos-otel`, `lugos-context`, `lugos-models` and `lugos-governance` at least 90 % of lines and 85 % of regions on 1.85.1 (`RS_COVERED`).

## Commands

`scripts/ci-local.sh install` builds the two Rust images, fetches the locked crates into `.cache/cargo` and writes the `cargo metadata` output. After a change to a `Cargo.toml`, regenerate `Cargo.lock` in the MSRV image with the network (`cargo generate-lockfile --manifest-path rust/Cargo.toml`, `CARGO_HOME=/app/.cache/cargo`), check that it holds only the crates above, and commit it. `rs-check` runs rustfmt, Clippy and the doctests; `rs-test` and `rs-test-latest` run the suites. `bun run size` reports sizes against `SIZE_TARGETS_RS`.

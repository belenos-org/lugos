# AGENTS.md — scripts

Rules for `scripts/`, on top of the [root contract](../AGENTS.md). These scripts are the gates: changing one is a design decision, proposed as such, never a way to turn a check green.

## The local pipeline

`scripts/ci-local.sh <stage>` runs each stage in a pinned container:

| Stage | What it runs | Network |
|---|---|---|
| `dco` | sign-off of every commit | no |
| `install` | frozen-lockfile install; the Python environments `python/.venv` (3.11) and `python/.venv-3.14` from `python/uv.lock` (`uv sync --locked`, cache in `.cache/uv`), and the pinned Bun binary copied to `.cache/bin` for the Python and Rust stages; the two Rust images built from `scripts/containers/rust.Containerfile` (1.85.1 and the current stable, each with rustfmt, clippy and llvm-tools), and, once `rust/Cargo.toml` exists, `cargo fetch --locked` into `.cache/cargo` and the `cargo metadata` output in `.cache/rust/metadata.json` | yes |
| `check` | format, lint, build, the cross-language suite's data (`conformance/` regenerated and compared), type-check, API snapshots, README blocks, size, licences, SPDX headers and licence copies, cassette secret scan, dependency graph, workflow pins, criteria, parity maps, no publication, export coverage of the usage tests | no |
| `test-bun`, `test-node`, `test-node24`, `test-node26` | the suites on Bun and Node 22 (with coverage), 24 and 26 | no |
| `py-check` | in the uv 3.11 image: `ruff format --check`, `ruff check`, the banned constructs (`typing.Any`, `typing.cast`, `# type: ignore`, `# pyright:` other than `strict`), pyright strict and `pyright --verifytypes` per package (`scripts/check-python.ts`), then the planted tests that need those tools (`scripts/test/python-tools.check.ts`) | no |
| `py-test`, `py-test-latest` | each Python package's `unittest` suite on CPython 3.11 with the coverage thresholds, and on 3.14 (`scripts/py-test.ts`) | no |
| `rs-check` | in the Rust 1.85.1 image: `cargo fmt --check`, Clippy over every target with `-D warnings` and `unsafe_code` forbidden (and `rust/clippy.toml`, which disallows every `std::net` type and method), Clippy outside tests with `missing_docs`, `unwrap_used`, `expect_used` and `panic` denied, the doctests and `cargo metadata` (`scripts/check-rust.ts`), then the planted tests that need the toolchain (`scripts/test/rust-tools.check.ts`) | no |
| `rs-test`, `rs-test-latest` | the Rust workspace's tests, offline and locked, on 1.85.1 with the coverage thresholds of `lugos-core` and `lugos-tools` (lines and regions, from `llvm-cov export`), and on the current stable toolchain (`scripts/rs-test.ts`) | no |
| `interop` | the run writers of each language (`scripts/interop-write.ts`: `tests/conformance/test_write_runs.py` in the uv 3.11 image, `tests/conformance_write_runs.rs` in the Rust 1.85.1 image), which write `conformance/out/<language>/runs/`; then, in the Bun image, the reference checks each record against its run fixture and resumes it (`LUGOS_CONFORMANCE_FROM=<language> bun scripts/conformance/interop.ts`). A language with no run writer yet has nothing to resume and passes | no |
| `pack` | builds, writes the SBOMs and packs the 16 archives into `.pack/` with `SHA256SUMS`, installs them in `node_modules/.cache/lugos-pack/`, then runs the smoke program on Bun and Node 22, 24 and 26 | no |
| `all` | every stage above; run it before each commit | `install` only |
| `live [smoke\|completion-tokens\|responses\|reasoning\|messages]`, `record-golden` | live sessions against the real provider, with the maintainer's approval and his key at a hidden prompt (Scaleway, or Anthropic for `messages`) | yes |

Run `scripts/ci-local.sh all > /tmp/all.log 2>&1; echo $?`: a pipe hides the exit code. The build empties each package's `dist/`, so two builds at once can fail each other; re-run before blaming the code.

## Why each gate exists

| Gate | Why it exists |
|---|---|
| SPDX copyright and licence lines on every source file, `"license": "CECILL-C"` and the licence copies in every package | Every source file is part of the CeCILL-C Software; the header names the licence and the copyright holders of each file, as cecill.info recommends, and copies travel with every archive Files git ignores, such as the private `docs/context/local/`, are skipped: they are never distributed, and `ci-local.sh` lists them with the host's git, since the images have none. |
| Licence allow-list over the whole tree, dev tools included (hence `vite` 7) | "100 % free" must hold for whoever builds lugos |
| `dependency-graph.json` edges, entry-point-only imports, in-package layers and purity (`check-deps`) | It is the architecture (ADRs 0001 and 0003) |
| No `node:*` import in `packages/core` | The core runs on any Web-standard runtime |
| Core coverage of 90 % of lines and 85 % of branches, measured by Vitest on Node | `bun test` does not measure branches |
| `--network=none` containers and a suite-wide `denyNetwork()` | Tests are deterministic and offline |
| Actions pinned by SHA, images by digest | The build must be reproducible |
| Size targets (`lib/size.ts`), reported by `report-size` | A small core and small packages are a promise; a target changes only by ADR |
| API reachability in `check-api`: every type an entry point's exports name is exported by that entry point | A caller must be able to name every type of the public API (ADR 0013, section 1) |
| Archives checked and smoke-tested installed (`pack`), and a CycloneDX SBOM per package whose closure has only allowed licences | What npm installs is what was tested, on every supported runtime (ADR 0013, sections 5 and 6) |
| Every export used by a usage test or excluded with a reason, and usage tests importing lugos only through `@lugos/*` entry points (`check-usage`) | The usage tests document the SDK: a newcomer learns each export from a program that imports it as an application does (M10, FR-USE1 and FR-USE2) |
| Usage tests counted toward the Node coverage (`scripts/lib/aliases.ts`): Vitest resolves `@lugos/*` to `src/`, Bun loads `dist/`, the `pack` stage the archives | A test kept only to carry coverage is not documentation; the built output and the archives stay tested as an application sees them (decisions, 2 Dec 23:30) |
| The cross-language suite's data regenerated and compared (`conformance/generate.ts --check`): the spec pin, the spec suite and the fixtures under `conformance/`, which two runs write byte for byte | The language implementations follow the reference's tests at the spec pin and reproduce its fixtures; a stale file would let them follow something the reference no longer does (ADR 0018, section 4) |
| Durable runs across languages (`interop`): each record another language writes must equal the reference's `record.json`, and the reference must resume it to the run fixture's events and final record | A run interrupted, killed or aborted in one language resumes in another; since every language's record equals the reference's, any pair interoperates (ADR 0018, section 5) |
| Parity maps (`check-parity`): one row per reference test file of the waves, counts read from the implementations' tests, one gap with a reason from a closed set for each entry not ported, none of `ts-only` or `divergence` on a guarded entry | A language implementation's coverage of the reference is counted, not claimed, and a promise of lugos never becomes an accepted gap (ADR 0018, section 4) |
| No publication anywhere (`check-publish`): no workflow line, package script, shell line, spawn, line of a Python `pyproject.toml` or Rust `Cargo.toml`, or Cargo alias of `rust/.cargo/config.toml` runs `npm publish`, `bun publish`, `changeset publish`, `npm dist-tag`, `uv publish`, `twine upload`, `cargo publish` or `cargo owner` | Only the maintainer publishes, from his machine (ADR 0013, section 7; ADR 0018, section 8) |
| The Python gates (ADR 0018, sections 6 and 8): licences over `python/uv.lock` and both environments, SPDX headers and licence copies, no network module outside the standard-library transport, test classes on `OfflineTestCase` or `OfflineAsyncTestCase`, each distribution's `lugos-*` dependencies and `lugos.*` imports along `dependency-graph.json` and no other runtime dependency (its `python` key), sizes against `SIZE_TARGETS_PY`, `py-check` (whose `pyright --verifytypes` counts the general diagnostics and those of `lugos.*` symbols, not the members a class inherits from the standard library: maintainer, 4 Dec), and `check-criteria` reading Python test titles, which cover a criterion only for a milestone whose specification carries `**Implementations:**` (ADR 0018 §8, B3) | Each promise holds in every language; their planted tests are in new files (`*-languages.test.ts`, `python-*.test.ts`, `python-tools.check.ts`), so the earlier gate tests stay byte-identical (FR-LANG0) |
| The Rust gates (ADR 0018, sections 7 and 8): licences over the `cargo metadata` output, with the deny-list of async runtimes and network crates, the crates ADR 0018 §11 approves and the one-row exception table (`unicode-ident` with `Unicode-3.0`, ADR 0001 §6, amended 4 Dec); SPDX headers, `CECILL-C` manifests and licence copies; no `std::net` (Clippy's disallowed types and methods, then the text scan of `check-deps`); each crate's dependencies and `lugos_*` paths against `dependency-graph.json` (its `rust` key); sizes against `SIZE_TARGETS_RS`; `cargo publish`, `cargo owner` and Cargo aliases refused; `rs-check`, `rs-test`, `rs-test-latest` | Each promise holds in Rust too; the planted tests are in new files (`*-rust.test.ts`, `rust-test.test.ts`, `rust-tools.check.ts`), so the earlier gate tests stay byte-identical (FR-LANG0). Until T12b adds `rust/Cargo.toml`, the Rust stages report that there is no workspace and the planted tests carry the proof |

## Writing scripts

- Scripts are TypeScript and use only `node:*` APIs, so they run under Bun and Node alike. Shell is limited to `ci-local.sh`.
- `scripts/conformance/` is the cross-language suite's code (ADR 0018, section 2). Unlike the other scripts, it imports the reference through its `@lugos/*` entry points, as `examples/` does, since it runs the reference to write the fixtures; it runs after `build`. `scripts/test/conformance/` holds the reference's tests of the suite.
- Each check fails naming the file and the rule, and has tests under `test/` that plant the violation it catches.
- Passing a key into a container goes by variable name only (`-e NAME`), never by value on a command line or on disk.

## Fault catalogues

`scripts/faults/<package>.json` lists planted faults, each a unique source replacement with the guarantee it breaks (M10). `bun scripts/faults.ts <package> --out <report.json>` plants each one alone, rebuilds, runs the package's tests and restores the sources, then rebuilds `dist/` (also on SIGINT and SIGTERM) and exits non-zero if that last rebuild fails; it edits the tree in place, so run it alone in a tree no one else is building, in the pinned Bun image, and check `git status` afterwards. It runs Bun only, so a fault that changes behaviour only on Node shows as survived. `compare-faults.ts` checks that every fault the pre-M10 baseline caught is still caught (FR-USE4); `minimality.ts` lists each test with the faults it alone catches and the exports its file alone covers (FR-USE5). A fault is added to a catalogue when a review finds a guarantee none of its faults breaks; one is never removed to make a report green.

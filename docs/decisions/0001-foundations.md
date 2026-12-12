# ADR 0001 — Foundations

- **Status:** Accepted by the maintainer on 2026-11-29 at 17:45 (proposed the same day)
- **Decider:** Jonathan Mercier (maintainer)
- **Sources:**
  - [decisions log](../context/decisions.md), entries of 2026-11-29;
  - [M0 specification](../context/plan.md#m0--specification-approved-by-the-maintainer-on-2026-11-29-at-1726);
  - [design](../context/design.md);
  - [external facts](../context/facts.md).

## Context

lugos is a small, free TypeScript SDK for building AI agents. It is Bun-first and must also run on Node 22 or later. Before any code exists, it needs a foundation that enforces its promises mechanically: free software, no telemetry, no implicit network calls and a small core.

This ADR records:

- the name, licence and scope;
- the repository layout;
- the toolchain and its pinned versions;
- the quality gates and how they run;
- what is deliberately deferred.

Each choice below was compared with alternatives on 2026-11-29. Where a claim was checked by running something, the probe is named.

## Decisions

### 1. Name, licence and scope

- **Positioning** (decided 2026-11-29 at 17:38).
  - **No premium tier and no toll.** There is no paid edition, no feature behind a paywall, and no hosted gateway or service between an application and its provider.
  - **Pure TypeScript.** The packages and the repository tooling are written in TypeScript.
  - **Vendor-neutral.** lugos is tied to no cloud vendor and no framework vendor. Every provider, store and service is an adapter supplied by the caller.
  - **Why the foundations look like this.** These promises drive several choices below: the licence and name deny-lists in section 6, the TypeScript-only tooling in sections 2 and 7, and the absence of any default provider.
- **Name.** The project is called `lugos` and its packages are `@lugos/*`. This was decided on 2026-11-29 at 15:21.
- **Licence.** The licence is CeCILL-C v1.0 (SPDX `CECILL-C`).
  - Every source file (`.ts`, `.js`, `.mjs`) starts with `// SPDX-License-Identifier: CECILL-C`.
  - Every `package.json` declares `"license": "CECILL-C"`.
  - CeCILL-C is free according to the FSF but **not OSI-approved**. lugos is never described as OSI-approved.
  - *Correction of 2026-11-30 (decision G6, option A: CeCILL-C alone).* CeCILL-C is also **GPL-incompatible (FSF)**: it lacks the GPL-compatibility clause of the basic CeCILL, so a GPL-licensed program cannot incorporate lugos. Its copyleft is scoped to lugos's source code, not to files: any modification or new function integrated into that code stays under CeCILL-C (Articles 1 and 5.3.2), while software that uses lugos without modifying it may take any licence (Articles 5.3.3 and 6.3). Every source file therefore also carries `// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors` above its licence line, and every package ships `LICENSE` and `LICENSE.fr` (Articles 5.3.1, 5.3.2 and 6.4; [decisions log](../context/decisions.md), 2026-11-30 at 11:05).
- **MVP scope.** The MVP is M0 to M3, about 12.5 agent-weeks (range 9 to 17). Accepting this ADR confirms that scope.
- **Abandonment criteria.** They are the six criteria in [plan.md](../context/plan.md#abandonment-criteria). They are reviewed at each milestone exit.

### 2. Repository layout

- **Workspaces.** The repository uses Bun workspaces with the glob `packages/*`. M0 contains only `packages/core`.
  - Nested protocol packages (`packages/protocols/*`) and their glob are decided in the M3 ADR.
- **Package shape.** Each package has:
  - `src/` and `test/`;
  - a `README.md` with purpose, install line, minimal example, API surface and non-goals;
  - a `package.json` with `"type": "module"`, explicit `exports`, `"sideEffects": false` and `"license": "CECILL-C"`.
- **Repository tooling.** It lives in `scripts/`, is never published, and uses only Web APIs and `node:*` modules (never `Bun.*`), so it runs on both runtimes.
- **The core stays Web-standard.**
  - `packages/core` is type-checked with its own tsconfig: `lib` `ES2023` + `DOM`, and `types: []`.
  - `process`, `Buffer` and `Bun` therefore do not type-check in core `src`. Probe P1 confirmed this with TypeScript 7.0.2.
  - Test files use a separate tsconfig.

### 3. Toolchain and pins

Dependencies are pinned to exact versions, and `bun.lock` is committed. Installs use `--frozen-lockfile`. Container images are pinned by tag and by the **multi-architecture index digest**, read from Docker Hub on 2026-11-29 (probe P2).

| Tool | Version | Licence | Role |
|---|---|---|---|
| Bun | 1.4.5, `docker.io/oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643` | MIT | Runtime, package manager, everyday test runner |
| Node | 22.23.5, `docker.io/library/node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb` | MIT | Compatibility runtime |
| TypeScript | 7.0.2 (native compiler, plus `@typescript/typescript-linux-x64`) | Apache-2.0 | Type-checking. Probe P1: it runs under Bun and Node and catches the planted strict-mode errors |
| Vitest | 5.1.2, with `@vitest/coverage-v8` 5.1.2 | MIT | Node 22 test run and coverage gate |
| Vite | 7.3.8 (peer of Vitest) | MIT | Pinned to 7.x, because Vite 8 depends on `lightningcss` (MPL-2.0) |
| Biome | 2.6.9 | MIT OR Apache-2.0 | Formatter and linter |
| Changesets | `@changesets/cli` 3.1.0 | MIT | Changelog and versioning |

Notes:

- **Images.** The Bun digest above matches the local image. The digest pinned in the first consumer's repository (`75cb…`) is the linux/amd64 platform manifest, not the index. lugos pins the index so that the same pin works on every runner architecture.
- **Addendum, 2026-11-30: newer Node LTS lines** (Beads `lugos-xyo`). Node 22 reaches end of life on 2027-04-30; Node 24 entered maintenance on 2026-10-20 and Node 26 has been Active LTS since 2026-10-28 (`nodejs/Release` `schedule.json`, read on 2026-11-30). Two images join the table, pinned by tag and index digest read from Docker Hub on 2026-11-30, both tags published on 2026-11-24:
  - Node 24.22.3, `docker.io/library/node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530`;
  - Node 26.13.1, `docker.io/library/node:26.13.1-bookworm-slim@sha256:0042e17d232a87a2cd485be1da7900fca4d10a4ad11b29e9285da1d2e54798c9`.

  The stages `test-node24` and `test-node26` run the same Vitest suite on them, without coverage, and are part of `all`. Coverage thresholds stay measured on Node 22, the oldest supported line, in `test-node`. Every package declares `"engines": { "node": ">=22" }`. Bun is not declared in `engines`: no package manager enforces that key, so it would be a second, unchecked statement of the Bun version, which the README states. `podman image inspect --format '{{.Digest}}'` returns the linux/amd64 platform manifest digest; the index digest is the one under `RepoDigests` that matches Docker Hub's tag digest.
- **TypeScript compilers.** The tsconfig used by the build is decided in M1. TypeScript 7.0.2 is pinned for type-checking now. If the M1 build or API-report tool needs the TypeScript 6 API, the M1 ADR records it.

### 4. Tests and coverage

The tests are the same files on both runtimes:

- test files import `describe`, `it`, `expect` and `vi` from `'vitest'`;
- `bun test` runs them everywhere, because Bun provides the `vitest` module natively;
- the Node 22 job runs the **same files** with Vitest and enforces coverage on `packages/core`: at least 90 % of lines and 85 % of branches.

**Why Vitest is needed on Node.** On 2026-11-29, `bun test` 1.4.5 reported 100 % coverage for a function with an unexecuted branch, and its lcov output contained no branch records. On the same file, Vitest reported 50 % of branches and failed on the 85 % threshold. The added cost is 44 development packages (31 MB) under MIT, Apache-2.0, BSD-3-Clause and ISC only.

**Alternatives rejected.**

| Alternative | Reason for rejection |
|---|---|
| `bun test` only | No branch coverage, and no Node run |
| `node:test` | Coverage is experimental on Node 22, and Bun supports it only partly |
| Vite+ | It is a superset (a Vite 8 fork, Vitest, oxlint, oxfmt and browser test packages) that overlaps Biome and brings nothing a library needs |

Tests never depend on wall-clock time, randomness or the network. Every step after `install` runs in a container started with `--network=none`. The `denyNetwork()` helper arrives with `@lugos/testing` in M1.

### 5. Formatting and linting

Biome 2.6.9 formats and lints the whole repository.

- `lint/correctness/noNodejsModules` is an error in `packages/core/**`.
- `lint/suspicious/noExplicitAny` is an error in `packages/*/src/**`.

**Alternatives rejected.**

| Alternative | Reason for rejection |
|---|---|
| oxlint + oxfmt (the first consumer's tools) | Two tools instead of one, and the `node:*` ban was not verified |
| ESLint + Prettier | Many more dependencies |

### 6. Licence and dependency policy

- **Allow-list.** The allow-list applies to the **whole dependency tree, development dependencies included**: MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC, 0BSD, CECILL-B and CECILL-C. This was decided on 2026-11-29 at 15:48.
- **SPDX expressions.**
  - With `OR`, at least one licence must be allowed.
  - With `AND`, every licence must be allowed.
  - Missing, unknown, `UNLICENSED` and `SEE LICENSE IN …` values fail.
- **Name deny-list.** It is independent of licences, because those packages are Apache-2.0. It refuses `@ai-sdk/gateway` and `@vercel/*` everywhere, under the rule "no hosted default, no implicit network call".
- **Inputs and checks.**
  - `scripts/check-licences.ts` reads `bun pm licenses --json`, which covers the installed tree.
  - It also reads `bun.lock`, so that the name deny-list covers every platform's optional packages.
  - `scripts/check-spdx.ts` checks the SPDX header of every tracked source file and the licence of every `package.json`.

### 7. Dependency graph

- **Source of truth.** The allowed edges between packages live in one machine-readable JSON file. The README diagram and [design.md](../context/design.md#package-boundaries-and-dependency-budget) mirror that file.
- **What the check refuses:**
  - an edge that is not allowed;
  - a package missing from the file (a new package needs an ADR);
  - a runtime dependency in `core`;
  - a deep import (`@lugos/x/src/...`);
  - a relative import that leaves its package.
- **Implementation** (decided 2026-11-29 at 17:38): a custom TypeScript script, `scripts/check-deps.ts`, about 60 lines and with no dependency. It reads `packages/*/package.json` and scans import specifiers.
  - Keeping it in TypeScript keeps the repository tooling in one language.
  - Its limit: it misses computed `import()` paths and `require`. These forms are rare, and package `exports` already blocks them at run time.
- **Alternative rejected: dependency-cruiser 18.9.0 (MIT).** It does real module resolution and also detects cycles, but adds a dependency tree that has not been licence-checked and more power than about fifteen packages need. Because the JSON file stays the source of truth, switching later is cheap.

### 8. One pipeline, run locally and in CI

- **`scripts/ci-local.sh` is the single definition of the quality gates.** It runs pinned containers under podman, in stages:
  1. `install` (with network);
  2. `check`: format, lint, type-check, licences, SPDX and dependency graph (without network);
  3. `test-bun` (without network);
  4. `test-node`: Vitest with coverage (without network).
- **GitHub Actions calls these same stages**, so local and remote runs cannot drift.
  - Actions are pinned by commit SHA.
  - A DCO job, run on the host, checks `Signed-off-by` on both pushes and pull requests.
  - Steps that need git (DCO, `changeset status`) run outside the slim images, which contain no git.
- **CI never publishes.** No `npm publish`, `bun publish` or `changeset publish` appears in a workflow. A static test enforces this.
- **Telemetry stays off.**
  - `DO_NOT_TRACK=1` is set in every container and job.
  - `bunfig.toml` sets `telemetry = false`.
  - Bun uploads crash reports by default only on macOS and Windows; this setting makes the behaviour the same everywhere.

### 9. Test fixtures for planted violations

Tests that prove a gate fails create their violating files in a temporary directory at test time. No violating file is ever committed, so the real gates over the repository stay green.

One-off proofs are recorded as task evidence (command, exit code and output): an uncovered branch, a type error, a `node:*` import in core and a misformatted file.

### 10. Releases

- Changesets is used for `changeset` and `changeset version` only. `bun install` refreshes the lockfile afterwards.
- `changeset publish` is never used: under Bun it does not rewrite `workspace:` ranges (changesets issue #1468, still open).
- Publication stays a manual step that needs explicit approval.
- The provenance mechanism is decided in the M8 ADR. npm provenance needs a CI identity, while CI never publishes on its own, so this tension is solved then.

### 11. Deferred work

The M0 specification excludes the following. Each item has its milestone:

| Item | Milestone |
|---|---|
| Public API report (api-extractor or a `.d.ts` snapshot) | M1 |
| Package size report | M1 |
| Build tool (`tsc -b` or `bun build` plus declarations) | M1 |
| `denyNetwork()` helper | M1 |
| Execution of README examples in CI (they stay illustrative until then) | M1 |
| Layout of the protocol packages | M3 |
| SBOM (CycloneDX) | M8, the exit criterion that requires it |
| Release provenance | M8 |

## Consequences

**Positive.**

- One command reproduces CI locally, offline after install.
- Licence, telemetry and dependency rules are enforced mechanically from the first commit.
- The core cannot use Node or Bun APIs without failing type-checking and lint.

**Costs.**

- There are two test runners for the same files. Tests stay within the API that both support (`describe`, `it`, `expect`, `vi.fn`). Determinism comes from injected `Clock` and `IdGen` rather than fake timers.
- Vite is held at 7.x until Vitest supports a Vite release without MPL dependencies, or until the policy changes.
- TypeScript 7 is recent. If a later tool needs the TypeScript 6 API, a second compiler may be added in M1.

**Follow-ups.**

- **npm scope `@lugos`:** decide whether to reserve it now or at first publication. This is open question 2 in the decisions log and does not block M0.
- **Bun 1.4.5 tag:** confirm the crash-report defaults at this exact tag; they were read on the `main` branch. This does not block M0, because `telemetry = false` covers both cases. **Done 2026-12-09 (`lugos-f32`):** read at `bun-v1.4.5` (commit `a7733435cf40429e3b35c36072769df2052b80f1`), §8 holds. `src/crash_handler/lib.rs:2707` (`is_reporting_enabled`) returns false when `bun_analytics::is_enabled()` is false, before its default; the default then uploads only on macOS and Windows ("Change in v1.1.10"), and on every OS in canary builds, which the pinned release image is not. `src/bunfig/bunfig.rs:431-437` sets analytics off for `telemetry = false`, and `src/analytics/lib.rs:47` also turns it off for `DO_NOT_TRACK`. So both of §8's settings disable crash uploads on every OS.

## Amendment 2026-12-02: milestones renumbered

*Milestones renumbered on 2026-12-02 (decisions, 12:57):* the maintainer inserted M8, an open model boundary ([ADR 0012](0012-open-model-boundary.md)), before `1.0`, which becomes **M9**. Here, "the M8 ADR" (provenance), the SBOM row and the release-provenance row now read M9.

## Amendment 2026-12-04: one licence exception, for `unicode-ident`

*The maintainer approved D1 of [ADR 0018](0018-multi-language-ports.md) on 2026-12-04 (decisions, 4 Dec: "Oui, pour unicode-ident seul").* Section 6 gains one exception to the allow-list. `Unicode-3.0` is allowed for the Rust crate `unicode-ident` alone, which every procedural macro (`serde_derive` among them) needs at build time and which is licensed `(MIT OR Apache-2.0) AND Unicode-3.0` for its Unicode data tables. The exception is a table keyed by ecosystem, package name and licence, `LICENCE_EXCEPTIONS` in `scripts/lib/licences.ts`, holding that one row. Any other package licensed `Unicode-3.0`, and `unicode-ident` under any licence outside the allow-list, still fails; the allow-list itself is unchanged for every other package. The licence line of the root `AGENTS.md` names the exception. A second row needs the maintainer's yes, like any licence outside the allow-list.

The licence check also covers the Rust tree (ADR 0018, section 8): the `cargo metadata` output that `scripts/ci-local.sh install` writes, with a name deny-list of async runtimes and network crates (`tokio`, `async-std`, `smol`, `mio`, `hyper`, `reqwest`, `ureq`, `socket2`), independent of licences like the npm one, and the closed list of crates ADR 0018, section 11 approves.

## Amendment 2026-12-12: a second licence exception, for `typing-extensions`

*Granted by the maintainer (decisions, 12 Dec, "Maintainer: FastAPI and axum as the equivalents of Elysia"; [ADR 0029](0029-web-framework-plugins.md) §3).* Section 6 also allows `PSF-2.0` for the PyPI distribution `typing-extensions` alone, which FastAPI and pydantic require. Any other package under `PSF-2.0` fails, and so does `typing-extensions` under another licence outside the list.

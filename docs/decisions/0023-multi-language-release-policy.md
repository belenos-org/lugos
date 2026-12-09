# ADR 0023 — Release policy across TypeScript, Python and Rust

- **Status:** Approved by the maintainer on 2026-12-09 with the recommendations of Q1 to Q7 (decisions, 9 Dec, "Maintainer: ADR 0023 approved"). Proposed by the agent the same day. It amends ADR 0018 D6 and §12, and ADR 0013 §2 (the package count).
- **Decider:** the maintainer (product decision: versions and promises, AGENTS.md "Ask before acting").
- **Sources:**
  - [ADR 0018](0018-multi-language-ports.md): D6, which recommends 0.y until parity thresholds, "then align their major and minor versions with the reference"; the status line records D6 as accepted only as "working names, `0.y`". §11 and its amendment of 2026-12-09 (semver bounds).
  - [ADR 0013](0013-one-point-zero.md): §2, one fixed group for the TypeScript packages, and §7, the maintainer publishes. [ADR 0020](0020-pin-window-and-follow-ups.md) §1: the conformance pin.
  - [docs/versioning.md](../versioning.md): it describes TypeScript only and says nothing about Python, Rust or versions across languages. [docs/releasing.md](../releasing.md): one procedure per registry.
  - The registries, read on 2026-12-09:
    - npm has 13 packages at 0.9.0 (2 Dec). `@lugos/context`, `@lugos/models` and `@lugos/governance` are not published.
    - PyPI has 8 of the 11 distributions at 0.1.0, uploaded on 8 Dec at 00:54 UTC, when `conformance/pin.json` named `91128970`. `lugos-otel`, `lugos-rag` and `lugos-models` are missing (`lugos-jml`).
    - crates.io has the 11 crates at 0.1.1, published at the pin `a912c290`. 0.1.0 is yanked.
  - Conformance at `a912c290`: Python ports 827 of 831 entries, Rust 796 of 831, with 40 rows in `conformance/divergences.md`. Interop is tested at one commit only: `scripts/interop-write.ts` (run records written by Python or Rust, resumed by the reference) and `scripts/interop-sealed.ts` (sealed stores opened by every language).
  - External practice, fetched on 2026-12-09:
    - [OpenTelemetry](https://opentelemetry.io/docs/specs/otel/versioning-and-stability/): "Different language implementations have independent version numbers", independent of the specification. Conformance is shown feature by feature in a [compliance matrix](https://github.com/open-telemetry/opentelemetry-specification/blob/main/spec-compliance-matrix.md).
    - [Protocol Buffers](https://protobuf.dev/support/version-support/): every language shares the minor and patch numbers, and each has its own major. A break in Python only moved Python from 5.29.0 to 6.30.0, while Java went from 4.29.0 to 4.30.0.
    - [Azure SDK](https://azure.github.io/azure-sdk/policies_releases.html): independent versions per language and per package.
    - [gRPC](https://github.com/grpc/grpc/blob/master/doc/versioning.md): the languages "try to stay synchronized in terms of major and minor version", on one schedule.
    - [semver.org](https://semver.org/) item 4: 0.y.z is initial development.
    - [Cargo](https://doc.rust-lang.org/cargo/reference/specifying-dependencies.html): a bump of the y in 0.y is breaking.

## Context

Three facts make identical numbers misleading today, and one makes the D6 recommendation hard to apply as written:

1. **The ports do not behave like the reference everywhere.** They miss 4 and 35 entries respectively, and 40 divergences are documented. A Rust "0.9.0" would claim the behaviour of the TypeScript 0.9.0 that it does not have.
2. **The ports follow a commit, not a release.** Python and Rust publish `context`, `models` and `governance`, which npm 0.9.0 does not contain. They implement the reference at a pin after 0.9.0, so "aligned with the reference's 0.9" would be false for them.
3. **Fixes are per language.** Rust 0.1.1 fixed a Rust-only defect on 9 Dec. Identical numbers would have forced an empty Python and TypeScript release, or broken the alignment.
4. **A port can break its own API alone.** Closing a divergence or fixing a port's types changes that port's public API, not the others'. Under D6's alignment, a port-only break before 1.0 needs a minor bump, and the port would then claim a reference minor that does not exist.

Nothing tells a user today which releases can read each other's data: run records, sealed stores, audit lines. The interop stage proves it only for three implementations at the same commit.

## Options compared

Each option is scored from 1 (poor) to 5 (good). A is independent numbers with the reference declared; B is D6 as written; C is independent until a joint 1.0, then aligned; D is identical numbers.

| Criterion | A | B | C | D |
|---|---|---|---|---|
| A user understands what a version means | 3 (needs the matrix) | 4 once aligned, false before (fact 2) | 4 | 2 (same number, different behaviour) |
| Cost of a release | 5 | 3 | 4 | 1 (empty releases) |
| A fix in one language only | 5 | 4 | 5 | 1 |
| Consistent with the ADRs | 3 (amends D6) | 5 (is D6) | 3 (amends D6) | 1 |
| Checkable by a gate | 5 (declared pin) | 3 | 4 | 5 |

The scenarios, with the numbers each option gives. Today TypeScript is at 0.9.0, Python at 0.1.0 and Rust at 0.1.1.

| Scenario | A | B (after alignment at 0.9) | C (before 1.0) | D |
|---|---|---|---|---|
| A Rust-only fix (as on 9 Dec) | Rust 0.1.1 | Rust 0.9.1 | Rust 0.1.1 | All at 0.9.1, two of them empty |
| A breaking API change in one port | Rust 0.2.0 | Rust 0.10.0, claiming a reference 0.10 that does not exist | Rust 0.2.0 | All at 0.10.0 |
| A divergence closed in Rust (behaviour moves to the reference) | Rust 0.2.0 (rule Q7) | as above | Rust 0.2.0 | All bump |
| The pin moves, with no Python or Rust change | No release; the next release declares the new pin | No release | No release | Two empty releases |
| One registry's release yanked | That registry only, fixed forward | Same | Same | Ambiguous: yank all, or diverge |

Replayed on the real releases, option A gives each one an unambiguous identity:

- npm 0.9.0 is the reference itself;
- PyPI 0.1.0 follows `91128970`;
- crates.io 0.1.1 follows `a912c290`;
- crates.io 0.1.0 is yanked.

Option B cannot number the Python 0.1.0 and Rust 0.1.1 releases honestly (fact 2).

## Decision (proposed)

Option A until parity, then a joint 1.0 (option C).

1. **Independent version numbers before 1.0.**
   - Each language keeps its own 0.y line.
   - Inside a language, every package moves in lockstep, as today: the TypeScript fixed group, the eleven Python distributions, the eleven crates.
   - The rules of [docs/versioning.md](../versioning.md) apply to each language's own public API.
2. **Each port release declares the reference it follows.** That reference is the conformance pin, a commit, not an npm version.
   - Cargo: `[package.metadata.lugos] reference = "<pin>"` in each crate's manifest; Cargo does not inherit package metadata from the workspace. Cargo keeps it in the packaged manifest; checked on 2026-12-09 with `cargo package`.
   - Python: a `[project.urls]` entry, `Conformance = "https://github.com/belenos-org/lugos/tree/<pin>/conformance"`. It becomes a `Project-URL` shown on PyPI; `[tool]` tables do not reach the wheel.
   - Each port's changelog names the pin and its parity counts.
   - A gate in `rs-pack` and `py-pack` refuses an archive whose declared pin differs from `conformance/pin.json`. A prototype outside the repository, run on 2026-12-09 on the real `lugos-core-0.1.1.crate`, gave three results:
     - with no declaration: red;
     - with `a912c290`: green;
     - with a stale pin `6d6eaf7e`: red, naming both commits.
3. **A generated compatibility matrix**, `docs/compatibility.md`, built from `conformance/pin.json`, the parity maps, `divergences.md` and the manifests' versions. For each language it gives:
   - the released version;
   - the pin it follows;
   - the ported and missing entries;
   - the open divergences.

   A freshness test fails when the file differs from what the generator writes.
4. **Data across languages.** The matrix states the only data promise the tests support: releases that follow the same pin read each other's run records and sealed stores. Data written by an older release is not promised until a test covers it (Q5).
5. **One release checklist for the three registries**, in `docs/releasing.md`:
   - pipeline green at the release commit, and commits pushed;
   - the declared pin equal to `conformance/pin.json`;
   - SBOMs present;
   - a dry run;
   - publication with a scoped token read from `~/.config/lugos/`;
   - a check in an empty project;
   - a yank and fix-forward plan;
   - a decisions row.
6. **A joint 1.0.0** once:
   - Python and Rust port every reference entry, apart from the divergences the maintainer accepts;
   - TypeScript has released the reference those ports follow.

   It also needs the data corpus of Q5, so that a cross-version data promise rests on a test. After 1.0, the three languages share the minor version, and a minor release means the same reference features. Patches stay free per language. Each language keeps its own major, as protobuf does (Q4).

## Questions for the maintainer

- **Q1. Numbering before 1.0.** Independent per language (A), or alignment now (B or D)? *Recommendation:* independent. Facts 1 to 3 make an aligned number false or costly.
- **Q2. The declared reference.** A pin in each port's metadata and changelog, checked by a gate in `rs-pack` and `py-pack`. *Recommendation:* yes; the carriers and the prototype are verified above.
- **Q3. The compatibility matrix.** A generated `docs/compatibility.md` with a freshness test, linked from the root README. *Recommendation:* yes.
- **Q4. Alignment.** Replace D6's "align at the parity thresholds" with the joint 1.0 of point 6? And after 1.0, how does a port break its API alone? *Recommendation:* the joint 1.0. After 1.0, (b): shared minor, with a major per language, as in protobuf, where a break in Python only moved Python from 5.29.0 to 6.30.0 and Java from 4.29.0 to 4.30.0. The alternative, (a), is that a port never breaks its API alone and waits for the next common major. It is stricter, but it holds a needed port fix until every language breaks. The agent's first draft recommended (a); the independent review below changed it.
- **Q5. Data written by older releases.** Promise nothing until a test covers it. Then keep a corpus per released version: the run records and a sealed store that each published release wrote, read by the current code of every language. *Recommendation:* yes, as a separate ticket and as a condition of the joint 1.0. `docs/versioning.md` already promises that "a state saved by one 1.x release resumes in any later 1.x release", and no test checks it today.
- **Q6. The common checklist** of point 5 in `docs/releasing.md`. *Recommendation:* yes.
- **Q7. A closed divergence is a breaking change for that port:** a minor bump before 1.0, unless the divergence row called the old behaviour a defect. *Recommendation:* yes.

## Independent review

A reviewer who read the same sources, without this ADR's conclusion, scored the options as follows:

| Option | Total out of 25 |
|---|---|
| A | 21 |
| B | 18 |
| C | 18 |
| D | 12 |

The reviewer chose A with a declared pin, revisited at 1.0 as C with a major per language.

- **Where the review agrees with this ADR:** facts 2 and 4, the scenarios, the data promise limited to one pin, and the carriers for the pin. Its scenarios match the table above.
- **Where it differs:**
  - C is scored lower on cost and on fixes in one language, because after 1.0 a shared major forces empty releases;
  - the per-language major is recommended after 1.0;
  - the data corpus is made a condition of 1.0.

  This ADR adopted all three (Q4, Q5, point 6).
- **Contradictions it found**, checked by the agent:
  1. **Package counts:** ADR 0013 §2 says "13 packages form" one fixed group, `docs/versioning.md` says "The 15 `@lugos/*` packages" and `docs/releasing.md` says 16. `typescript/packages/` holds 16, and npm has 13.
  2. **D6 approval:** it was approved only as "working names, `0.y`". The uncommitted PyPI section of `docs/releasing.md`, from another session, says the ports stay "on their own 0.y line until parity (ADR 0018, D6)", which implies an alignment that was never decided.
  3. **ADR 0018 §12** still says nothing is published. Its amendments of 8 and 9 Dec cover SBOMs and semver bounds, not the publications.
  4. **`docs/versioning.md`** describes TypeScript only.

  The planned changes below fix 1 to 4 in the same change.

## Planned changes, applied only after approval

- `docs/versioning.md`: a section "Python and Rust" with three points:
  - each implementation has its own 0.y line until the joint 1.0;
  - the table's rules apply to each language's own API;
  - a port release names the reference pin it follows, and `docs/compatibility.md` lists them.
- `docs/releasing.md`: the common checklist of point 5 at the top; the three registry sections keep their commands.
- ADR 0018: D6 amended by this ADR. §12 is marked superseded by the publications of 8 and 9 Dec.
- The package counts made consistent: `docs/versioning.md`, ADR 0013 §2 by amendment, and `docs/releasing.md`, which says which of the 16 packages are published.
- Code, test-first:
  - the pin check in `scripts/lib/rs-publish.ts` and its Python counterpart;
  - `[package.metadata.lugos]` in `rust/Cargo.toml`;
  - a `Conformance` URL in each `python/*/pyproject.toml`;
  - the matrix generator and its freshness test.

## Consequences

- A user reads a port's version together with its pin and parity in the matrix, not by comparing numbers across languages.
- Pin moves cost no release. A port's next release picks up the new pin, and the gate makes it say so.
- 1.0 becomes a joint, checked event, defined by the parity counts.

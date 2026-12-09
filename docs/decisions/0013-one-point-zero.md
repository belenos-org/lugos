# ADR 0013 — 1.0: the public API, versioning, guides, standards, archives and SBOM (M9)

- **Status:** Amended by the maintainer at M9's acceptance (2026-12-02, 20:27): the first published release is **0.9.0**, not 1.0.0, "as we do not say [it] is stable"; until 1.0.0 each change costs one level less ([docs/versioning.md](../versioning.md#before-10)). Everything else below stands, read with 0.9.0 for the first release. Accepted by the maintainer (2026-12-02, 18:45: "approved, go ahead with T2"). Proposed (2026-12-02, 18:44) after an independent review ("revise": B1, B2, I1 to I7, M1 to M6, all applied). M9 is outside the delegation (decisions, 12:57, 2 Dec): the maintainer approves this ADR and the M9 specification.
- **Decider:** the maintainer. He answered three questions on 2026-12-02 (decisions, 18:40, 2 Dec): all 13 packages at 1.0.0 in one fixed version group; adding a member to a public union is a minor change, documented; publication is done by him from his machine, CI never publishes.
- **Sources:**
  - the roadmap row M9 (`plan.md`): "API frozen (type report). Guides for each package. A standards conformance table (which version of each standard, which parts). `LICENSE` and `LICENSE.fr` in every npm archive. Tested on Node 22, 24 and 26 and on Bun. SBOM and licences clean. npm publication **with approval**";
  - [ADR 0001](0001-foundations.md), section 10 (changesets, `changeset publish` never used because it does not rewrite `workspace:` ranges under Bun; provenance deferred to this ADR) and the deferral table ("SBOM (CycloneDX) | M8", now M9); [ADR 0002](0002-core-runtime-and-provider-contract.md), section 10 (the `api/` snapshots, api-extractor rejected for its licences); [ADR 0008](0008-durable-runs.md), section 7 (the status mappings serve this table) and the placement of the durable desk "revisited before the API freezes"; [ADR 0012](0012-open-model-boundary.md), consequences (widening `ModelStreamPart` treated as minor);
  - the code at `b16af6f`: `scripts/lib/api.ts` (the snapshot is every emitted declaration), `scripts/lib/spdx.ts:138-171` (the licence copies), `scripts/ci-local.sh:25-78` (Bun 1.4.5, Node 22, 24 and 26), `.changeset/config.json` (no fixed group), `packages/*/package.json` (`private: true`, `0.0.0`, `workspace:*`), `api/hitl.d.ts:221` (`DeskOptions` used by `createApprovals` but not exported);
  - the M9 research of 2026-12-02 (three read-only workers: packaging and release, API freeze, guides and standards), summarised in the specification.

## Context

M0 to M8 are accepted. The 13 packages are complete for 1.0's scope, but nothing yet makes them a release:

- **The API has no stated boundary.** The `api/` snapshots concatenate every emitted declaration, internal modules included; that is a strict change detector, not a definition of the public API. No document says what a breaking change is after 1.0. A few types used in public signatures cannot be named by a caller (`DeskOptions`).
- **There are no guides.** Each package has a README with a fixed template (purpose, install, minimal example, API surface, non-goals); none walks a reader through a task from start to end. The word "guide" is defined nowhere.
- **The standards lugos follows are scattered** over ADRs, constants and fixtures (MCP 2026-07-28, A2A 1.0, AG-UI 1.0, A2UI 1.0, OpenTelemetry GenAI conventions v0.1.0, Open Responses 2026-04-24, the Messages API 2026-10-21, Standard Schema 1.1.0). No single place says which version and which parts.
- **No archive has ever been built.** That each archive holds `LICENSE` and `LICENSE.fr` is inferred from `files`, never observed; nothing checks that `workspace:` ranges are rewritten; the tests run on the workspace sources, not on what npm would install.
- **There is no SBOM**, and the licence check covers the whole tree, not each package's runtime closure.

## Decisions

### 1. The public API, and the type report that freezes it

The public API of a package is what its `exports` entry points export: values, types, the shape of every event, stream part, error `code`, serialized state and contract case they expose, and the documented wire behaviour toward each standard. A module not reachable from an entry point is internal, even when its declaration appears in a snapshot.

The `api/` snapshots stay as they are (ADR 0002, section 10): they are the **type report**. They catch every change, internal ones included; a reviewer classifies each diff with section 2. Narrowing them to the entry-point surface would need a declaration bundler: api-extractor is still excluded by its licences, and a hand-written bundler is more code than the problem. "Frozen" means: from 1.0.0 on, a snapshot diff that is breaking under section 2 needs a major changeset, and the gate already forces a changeset with every diff (`packages/AGENTS.md`).

Before the freeze, every type that appears in a public signature is exported from its entry point, so that a caller can name it. `check-api` gains a reachability check over the snapshots, with the repository's own lexer (TypeScript 7's compiler API is published only as `unstable/`): for each declaration an entry point exports, every type it names must be exported by that entry point. On 2026-12-02 it would report at least `DeskOptions` (`hitl`), `Fetch` (`a2a`, `mcp`), `ApprovalPredicate`, `UsageEvent` and `Step`. Function names stay as they are: the verbs (`define*`, `connect*`, `create*`, nouns for adapters) follow what each function does, and renaming now would cost every reader of the docs for no behaviour.

**The durable desk stays in `@lugos/hitl`** (ADR 0008's placement review). It is built on the approval store that `hitl` already owns, `hitl` stands at 878 of its 900 lines, and moving it would create a package or grow the core for no caller's benefit. A move after 1.0 would be a major change.

### 2. Versioning after 1.0

All 13 packages form one **fixed group** in changesets: they share one version and are released together. 1.0.0 is reached by one `major` changeset for every package (0.0.0 + major = 1.0.0); the pending changesets (74 on 2026-12-02) become the 1.0.0 changelog.

| Change | Version |
|---|---|
| Removing or renaming an export, a field, an option or a contract case; narrowing an accepted input; widening a returned type outside a union; changing a documented behaviour or a default; a new required option | major |
| Adding an export, an optional option or field; **adding a member to a public union** (an `AgentEvent` type, a `ModelStreamPart` kind, an error `code`, a status); a new contract case for behaviour already documented; following a new version of a pinned standard where the change is additive | minor |
| A fix that restores documented behaviour; documentation; internal declarations | patch |

Consumers must give every `switch` on a lugos union a default branch; the versioning guide says so and the examples do it. OpenTelemetry attributes marked *Development* in the pinned conventions follow the conventions in a minor release with a changeset note, because a span attribute is observable data, not a type. Deprecation: an export is marked `@deprecated` with its replacement for at least one minor release before a major removes it.

### 3. Guides

A **guide** is a task-oriented walk-through in `docs/guides/`, one per package (13), written for a developer who has not read the code: the problem, a complete program that solves it, what happens at each step, the failure cases and the next guide to read. A README stays the reference (purpose, install, minimal example, API surface, non-goals) and links to its guide. Every `ts` block of a guide is type-checked like the README blocks, and blocks tagged `ts runnable` run offline under `denyNetwork`, extending `check-readme` and `examples/readme-blocks.test.ts` to `docs/guides/*.md` (a recorded gate change). The root README and guides name no other agent framework or vendor, except the Messages API's owner (decisions, 13:19, 2 Dec, P3).

### 4. The standards conformance table

`docs/standards.md` holds one row per standard or format: its version, lugos's role (client, server-side stream, validator, wire format, mapping), the parts covered, the parts not covered, and the tests that are its evidence. It also says how strong the evidence is: ported from an official suite, an official oracle, a vendored schema excerpt, or hand-written cassettes. A test reads the table and checks that each evidence path exists and that each version equals the pinned value in the code or fixtures (`GEN_AI_SEMCONV`, the MCP protocol version, `A2A-Version`, the `@ag-ui/core` version, the A2UI `version`, the Open Responses fixture, the Messages API version, the `@standard-schema/spec` version), so the table cannot drift. Chat Completions, embeddings and transcription have no versioned specification; their row says so and names the cassettes that pin the behaviour. AGENTS.md and Agent Skills are listed as not implemented.

### 5. Archives and runtimes

Each manifest loses `private`, gains `publishConfig: { access: 'public' }` and `keywords`, and keeps its `files`. A new script, `scripts/pack.ts`, builds and runs `bun pm pack` for each package into a scratch directory and checks every archive: it holds `package.json`, `README.md`, `LICENSE`, `LICENSE.fr` and `dist/` with no test file and no `.tsbuildinfo`; its `package.json` has no `workspace:` range and names the group's version for every `@lugos/*` dependency.

The archives are then installed offline into a scratch project, `node_modules/.cache/lugos-pack/`, as npm would lay them out: `node_modules/@lugos/<name>` is each archive extracted, and each third-party runtime dependency its packed manifest names is a link to that package's store directory under `node_modules/.bun/`, located from `bun.lock` (Bun's isolated install keeps third-party packages out of the root `node_modules/`, so plain resolution would not find them). A smoke program first imports, from each archive's directory, every third-party dependency of its manifest (`@lugos/mcp` loads its SDK lazily, so importing the entry point alone proves nothing), then imports every entry point and runs one agent with one tool on a scripted model. It runs on Bun 1.4.5 and Node 22, 24 and 26, in the pinned images, as a new `pack` stage of `scripts/ci-local.sh` and of CI: it builds, writes the SBOMs and packs in the Bun image, keeps the archives in the git-ignored `.pack/` with a `SHA256SUMS` file, then runs the smoke in the Bun image and in each Node image. The existing test stages keep running on the sources.

### 6. SBOM and licences

`scripts/sbom.ts` writes one **CycloneDX 1.6 JSON** SBOM per package, `sbom.cdx.json`, from `bun.lock`, with no new dependency: the package as `metadata.component`, its runtime dependency closure as `components` with `purl`, version and SPDX licence, and the dependency graph. The closure is the transitive `dependencies` and required `peerDependencies` of the package, `@lugos/*` packages included; optional peers are excluded. Each licence is read from that version's own `package.json` in the store, because `bun pm licenses` gives one licence per name across versions. `sbom.ts` runs in the Bun image (the host's Bun may be older). Its output is checked against a vendored excerpt of the CycloneDX 1.6 JSON schema, as the Open Responses requests are checked against theirs. It has no timestamp and no random serial number, so the same lockfile gives the same bytes. `pack.ts` writes each `sbom.cdx.json` just before packing; the file is git-ignored and never committed, so `changeset version` cannot leave it stale. Each archive includes it (`files`). The licence check, in `check`, gains a per-package check on the closures computed in memory: every component has a licence on the allow-list.

### 7. Publication

Publication stays a maintainer action, done from his machine with two-factor authentication; CI never publishes and `changeset publish` is never used. `docs/releasing.md` is the runbook: check `npm whoami`, the registry and the `@lugos` scope; `changeset version` on the host (its changelog generator needs git, which the images lack), checking each `CHANGELOG.md`; commit; `scripts/ci-local.sh all`, whose `pack` stage builds and tests the 1.0.0 archives; then `npm publish <archive> --access public` for exactly those archives, each shasum checked against `SHA256SUMS`, in dependency order (core first). The published files are the tested files. No npm provenance attestation: it needs a CI identity, which the rule excludes. The scripts print the publish commands and never run them; a check fails when a spawn or exec argument list, a workflow `run:` line or a `package.json` script invokes `npm publish`, `bun publish`, `changeset publish` or `npm dist-tag`.

## Alternatives rejected

- **Independent versions, or 0.x for `otel`, `mcp` and `a2a`.** The maintainer chose one fixed group: one version to read, and the pinned standard versions in the table say what each release follows.
- **Union widening as a major change.** Every new event or new standard feature would need a major release; the maintainer chose minor with the default-branch rule, which ADR 0012 already applied.
- **Publishing from CI with provenance.** It breaks the rule that CI never publishes; the maintainer chose local publication.
- **Narrowing the snapshots to the entry-point surface.** It needs api-extractor (excluded by licence) or a hand-written declaration bundler; the full snapshots are stricter and section 1 states the boundary in words.
- **A third-party SBOM generator.** Each is a new dependency with its own tree; the lockfile already holds every fact a CycloneDX document needs.
- **Moving the durable desk out of `hitl`.** No caller benefits; it would add a package or core lines.
- **Guides inside the READMEs.** A README is a reference read in a minute; a task walk-through doubles its length and buries the API surface.

## Consequences

- From 1.0.0 on, every snapshot diff is classified with section 2's table, and a breaking one needs a major changeset.
- The `check` gates grow by three checks (guides' blocks, the standards table, per-package SBOM licences) and CI by one stage (`pack`); each is a recorded gate change of this ADR.
- The `@lugos/*` archives carry their licence texts and their SBOM, and are tested as installed, on every supported runtime.
- The first publication still needs the maintainer's explicit yes on the day.

## Amendment 2026-12-09: sixteen packages in the fixed group

Recorded with [ADR 0023](0023-multi-language-release-policy.md) (decisions, 9 Dec, "Maintainer: ADR 0023 approved"). The fixed group of §2 now holds the 16 packages under `typescript/packages/` (`.changeset/config.json`). 13 were published at 0.9.0, and `context`, `models` and `governance` join at the next release. `docs/versioning.md` and `docs/releasing.md` say 16.

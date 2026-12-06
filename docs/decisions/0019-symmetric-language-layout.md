# ADR 0019 — A symmetric per-language repository layout (M17)

- **Status:** Accepted by the maintainer on 2026-12-07 (decisions, 7 Dec): "Approuver (c)" (this layout: self-contained `typescript/`, `python/` and `rust/`, with `conformance/`, `docs/`, `scripts/` and the Bun tooling at the root); "Autoriser" (the amendments of section 6: the sixteen frozen test files and FR-LANG0, each with an `AMENDED` entry in FR-LANG0, FR-RES0, FR-CTX0 and FR-GOV0 as M14 did for M12 and M13; fixtures, frozen sources, API snapshots and the pin `d93b935` untouched; each gate keeps its rule, gets a planted test, and every listing asserts a non-zero count); "Accepter" (the links of the published 0.9.0 archives into `tree/main/packages/` break; new metadata ships with the next release; 0.9.0 is never republished). Before that: proposed on 2026-12-07 by the agent, not reviewed independently. M17 is outside the delegated approval (M2 to M8, M12 to M14, M16).
- **Decider:** the maintainer for the amended evidence criteria and the layout itself (a product-visible change: repository URLs in published manifests); the agent for the migration mechanics.
- **Sources:**
  - Beads epic `lugos-gj4` (M17);
  - [ADR 0018](0018-multi-language-ports.md), sections 1 (FR-LANG0 freezes the reference after M15; "the next TypeScript milestone amends it explicitly, with a pin move"), 2 (the current layout), 4 (the spec suite and the parity maps key reference tests by path) and "Alternatives rejected" (amending FR-RES0, FR-CTX0 and FR-GOV0 was rejected for M15 so as not to reopen accepted evidence);
  - `scripts/test/m11-evidence.test.ts` to `m15-evidence.test.ts` and their fixtures under `scripts/test/fixtures/`;
  - an inventory of every layout-sensitive reference in the tree at `b74d031f` (a script kept with the private research notes), and a trial move in a scratch clone at the same commit (section 3);
  - tool documentation: Bun workspaces (`bun.com/docs/install/workspaces`: the root `package.json` `workspaces` field takes globs), Cargo workspaces (`doc.rust-lang.org/cargo/reference/workspaces.html`: "The workspace root is the directory where the workspace's `Cargo.toml` is located"; `Cargo.lock` and `target` live there), uv workspaces (`docs.astral.sh/uv/concepts/projects/workspaces/`: a `[tool.uv.workspace]` table "will implicitly create a workspace rooted at that package"; one shared lockfile), Biome (`biomejs.dev/guides/big-projects/`: "Biome uses the nearest `biome.json` file"; nested files set `"root": false` or `"extends": "//"`), Vitest CLI (`vitest.dev/guide/cli`: `--config`, `--root`, `--dir`).

## Context

lugos ships one SDK per language. The TypeScript reference occupies the repository root: `packages/`, `api/*.d.ts` (with `api/python/` and `api/rust/` nested under it), `examples/` (TypeScript only), and the root `package.json`, `bun.lock`, `bunfig.toml`, `bunfig.live.toml`, `biome.json`, `tsconfig.json`, `tsconfig.base.json`, `tsconfig.build.json`, `vitest.config.ts` and `test-setup.ts`. Python (`python/`) and Rust (`rust/`) are self-contained workspaces beside it. A reader cannot tell from the tree that TypeScript is one language among several, and a new language has no obvious place for its API snapshots or examples.

Facts that constrain any move (measured at `b74d031f`):

1. **The gates are TypeScript run by Bun from the repository root** (scripts/AGENTS.md: "Scripts are TypeScript and use only `node:*` APIs"). The root `package.json` therefore carries the repository's tooling as well as the reference's workspace: `vitest`, `typescript`, `@biomejs/biome`, `@changesets/cli` and `pyright` (used by the Python gates). It is not only the TypeScript SDK's manifest.
2. **Data keys reference tests by path.** `conformance/spec-suite.json` (279 path lines), the parity maps (189 rows each), `conformance/guarded.json`, the `# Ports:` and `//! Ports:` lines of 362 Python and Rust test files, the fault catalogues `scripts/faults/**/*.json` (1,396 `file` and reason lines), the red-evidence records `docs/context/usage/m1{1..5}-red-evidence.md`, and the four hash fixtures `scripts/test/fixtures/m1{2,3,4}-suite-*.json` and `m15-pin-d93b935.json` (1,463 key lines) all name files as `packages/…`, `api/<name>.d.ts` or `examples/…`, relative to the repository root.
3. **Frozen files read the tree from the repository root.** FR-LANG0 hashes 706 files at the pin `d93b935`, among them every `*.test.ts` that existed then under `scripts/test/` and `examples/` (30 and 15 files). Sixteen of them read the real tree by a root-anchored path (section 6). Changing a byte of any of them fails FR-LANG0, and those that the M12 to M14 suites also hash fail FR-RES0, FR-CTX0 or FR-GOV0.
4. **Planted gate tests build scratch trees of the current shape** (`packages/<name>/src`, `api/<name>.d.ts`, `examples/…` under a temporary root) and call the gate libraries with that root. The libraries' contract is therefore "a root that contains `packages/`, `api/` and `examples/`".
5. **The trial move** (`git mv` of `packages/`, `examples/`, `api/*.d.ts`, `tsconfig.base.json` and `tsconfig.build.json` into `typescript/`, the five root configuration files adjusted, `bun install --offline`) builds, and 946 files show as 100 % renames. Of the gate and example suites, 29 tests in 27 files then fail that passed before; `reachability.test.ts` does not fail but passes vacuously, because `api/` still exists and holds no `.d.ts` file.
6. **lugos 0.9.0 is published on npm** (3 Dec). Its manifests carry `homepage: …/tree/main/packages/<name>#readme` and `repository.directory: packages/<name>`, and its READMEs link `…/tree/main/packages/<name>/test/usage`. Those links go to `main` and stop resolving after a move; the published archives cannot change. No Python or Rust artefact is published.

## Decision

### 1. The layout

```
typescript/                 the reference implementation, shaped like today's root
  packages/<name>/          unchanged inside (src/, test/, package.json, tsconfig*.json, README.md)
  api/<name>.d.ts           the TypeScript API snapshots
  examples/                 the runnable examples
  tsconfig.base.json        moved: packages/*/tsconfig.json keep `../../tsconfig.base.json`
  tsconfig.build.json       moved: its `packages/<name>/tsconfig.build.json` references stay valid
  AGENTS.md                 packages/AGENTS.md and examples/AGENTS.md rules, regrouped
python/                     unchanged, plus api/<name>.pyi (from api/python/)
rust/                       unchanged, plus api/<crate>.txt (from api/rust/)
conformance/  docs/  scripts/  .github/  .changeset/   shared, at the root
package.json  bun.lock  bunfig.toml  bunfig.live.toml  biome.json  tsconfig.json
vitest.config.ts  test-setup.ts  dependency-graph.json   repository tooling, at the root
```

Each language directory holds its SDK, its API snapshots and its examples; a new language adds one directory (and its rows in `dependency-graph.json`, `conformance/parity/` and `scripts/`). The root keeps what all languages share and the repository's tooling. The root `package.json` stays the Bun workspace root, with `"workspaces": ["typescript/packages/*"]`: the gates under `scripts/` import `vitest`, `typescript` and the reference's `@lugos/*` entry points, and Node resolution looks for `node_modules` upward from the importing file, so the tooling's install must sit at or above `scripts/`. This is stated as the reason the root is not empty, not as a TypeScript privilege: it is the gate runtime, as `pyproject.toml` and `Cargo.toml` are those workspaces' tool runtimes.

### 2. Path identities are relative to a language root

A path that identifies a reference file in data (spec suite, parity maps, guarded titles, `Ports:` lines, fault catalogues, red-evidence records, hash-fixture keys, decisions and ADRs) is **relative to the reference's language root**, `typescript/`. Under the layout of section 1, every such identity written so far (`packages/core/test/acceptance/tool-loop.test.ts`, `api/core.d.ts`, `examples/guides.test.ts`) is already correct, byte for byte: no data file and no history is rewritten. Python and Rust identities stay relative to the repository root (`python/…`, `rust/…`), as written today, since those trees do not move.

One module, `scripts/lib/layout.ts`, owns the mapping: `LANGUAGE_ROOTS = { typescript: 'typescript', python: 'python', rust: 'rust' }` and `resolveReference(repo, id)`, which joins `typescript/` to an id under `packages/`, `examples/` or `api/<name>.d.ts`, and leaves other ids as they are. Every gate that turns an identity into a file goes through it; no other script writes `typescript/`.

### 3. Gate libraries keep their contract; entry points pass the language root

The gate libraries (`scripts/lib/*.ts`) keep their contract "a root that contains `packages/`, `api/` and `examples/`" (fact 4), so the planted tests keep passing unchanged. A library that reads both the reference and shared data takes a `Root`: either one directory (a repository whose TypeScript language root is the repository root, the shape of every scratch repository) or a `Layout` naming both directories. Their command-line entry points (`scripts/check-*.ts`, `build.ts`, `report-size.ts`, `pack.ts`, `faults.ts`, `conformance/generate.ts`, …) pass `join(repo, 'typescript')` where they pass the repository root today, and the repository root where a gate reads shared data (`dependency-graph.json`, `conformance/`, `docs/`, `scripts/test`). Gates that read both receive both, as two named parameters. Only `scripts/lib/layout.ts` names the TypeScript language root, so no gate keeps an implicit old path.

### 4. Configuration files

- `tsconfig.base.json` and `tsconfig.build.json` move into `typescript/` unchanged; the root `tsconfig.json`, `scripts/tsconfig.json` and the `tsc -b` call of `build.ts` follow them.
- `package.json`: the workspace glob, the `typecheck` script (its 33 `tsc -p` paths) and `test:node`; `bun.lock` is regenerated by `bun install` in the pinned image (workspace paths only; the review checks that no resolved version changes).
- `biome.json`: the two `packages/…` overrides and the `!api` exclusion become `typescript/packages/…`, `!typescript/api`, `!python/api`, `!rust/api`. One root configuration stays (Biome uses the nearest `biome.json`; a nested one would only add a file).
- `vitest.config.ts` and `test-setup.ts` stay at the root: `test-setup.ts` is also Bun's suite-wide preload for `scripts/test/`, and the Vitest run covers `typescript/packages/*/test` and `typescript/examples`. Their globs and import path change.
- `.gitignore`: `packages/*/sbom.cdx.json` becomes `typescript/packages/*/sbom.cdx.json`.
- `python/pyproject.toml` (ruff `extend-exclude`) and `python/pyrightconfig.json` (`exclude`) gain `api`, since `pyright` and `ruff` would otherwise read the `.pyi` snapshots as sources.
- Python and Rust tests that replay the reference's cassettes (`python/provider-http/tests/support/cassettes.py`, `python/testing/tests/conformance/test_cassettes.py`, `rust/testing/tests/conformance_cassettes.rs` and their siblings, 42 lines) gain the `typescript/` segment; their `conformance/` paths do not change.
- The published manifests' `homepage` and `repository.directory` (16 packages) and the README links into the tree change on `main`; the published 0.9.0 links break (fact 6). A redirect note in `packages/` is not kept (it would be an orphan path); the root README states where the packages moved.

### 5. Migration in stages, each green

`AGENTS.md` requires `scripts/ci-local.sh all` before every commit, and a pure rename cannot pass the gates (fact 5). The stages are therefore:

- **Stage 0 — indirection, at the old layout.** Add `scripts/lib/layout.ts` with `LANGUAGE_ROOTS.typescript = '.'`, route every entry point and every identity resolution through it (section 3), and amend the evidence tests as section 6 allows. Each gate changed gets a planted test, in a new file, that builds a scratch repository with the reference under a non-empty language root and shows the gate reading it there (red before the routing, green after). Behaviour at the old layout is unchanged; every check output is byte-identical to the previous commit's.
- **Stage 1 — renames, one commit per language.** (a) TypeScript: `git mv packages examples typescript/`, `git mv api/*.d.ts typescript/api/`, `git mv tsconfig.base.json tsconfig.build.json typescript/`, flip `LANGUAGE_ROOTS.typescript` to `'typescript'`, and the configuration files of section 4. (b) Python: `git mv api/python python/api` and the two tool exclusions. (c) Rust: `git mv api/rust rust/api`. In each commit, `git diff -M100% --name-status HEAD~1` lists every moved file as `R100`; the other entries are exactly the configuration files of section 4 and the flipped constant.
- **Stage 2 — the gates' own texts.** Error messages, comments and `AGENTS.md` paths that name `packages/` as a repository path; the per-folder `AGENTS.md` files move with their folders (`packages/AGENTS.md` and `examples/AGENTS.md` into `typescript/`, regrouped), and the root `AGENTS.md` table follows (FR-LANG41 checks that table).
- **Stage 3 — documents.** The root README, `CONTRIBUTING.md`, `docs/context/README.md`, `environment.md`, `design.md`, `docs/standards.md` (its evidence column: 87 paths, read by `check-standards`), the guides and the package READMEs. Dated history (decisions rows, accepted ADRs, reviews, usage reports, changelogs) is not rewritten: a path there is an identity in the sense of section 2.

**Equivalence proof**, recorded in the epic's closing decisions row: per language, the same test files, test counts and test titles before and after (`bun test` and Vitest JSON reporters, `unittest` and `cargo test` listings, compared as sorted lists); `check-parity` still 682 / 690 (Python) and 663 / 690 (Rust); `check-criteria` 46 / 46 for M15 and unchanged for every milestone; `bun run size`, `check-api` (all three languages), `check-usage` and `conformance/generate.ts --check` outputs byte-identical apart from path prefixes, compared after stripping `typescript/`; `git diff -M100%` of each stage-1 commit as above; a fresh `git clone` passing `scripts/ci-local.sh all`; and a scan (the inventory script) finding no root-anchored `packages/`, `examples/` or `api/<name>.d.ts` path outside dated history and section 2's identities. Every gate that lists files must also assert a non-zero count, so that a missing directory fails instead of passing vacuously (fact 5, `reachability.test.ts`).

### 6. The frozen evidence: what must be amended

The sixteen frozen files that read the tree by a root-anchored path, and fail or pass vacuously after the move whatever the gate libraries do:

| File | Lines | What breaks |
|---|---|---|
| `scripts/test/m11-evidence.test.ts` | 25, 35–36 | `api/evals.d.ts` and the red-evidence rows' test files, read from the repository root |
| `scripts/test/m12-evidence.test.ts` | 70, 113, 138, 143, 188–190 | FR-RES0 reports every `packages/` and `examples/` key as removed; `checkUsage(root)` finds no package; README, guides test, red-evidence files and API snapshots not found |
| `scripts/test/m13-evidence.test.ts` | 78, 114, 137, 142, 207–208 (+ the snapshot read) | as M12, for FR-CTX0, FR-CTX27 and FR-CTX28 |
| `scripts/test/m14-evidence.test.ts` | 95, 116–117, 120–121, 125, 216, 239, 242, 329–333 | FR-GOV0 keys removed; FR-GOV1 `filesUnder('packages/core/src')` and `api/core.d.ts` missing; `measureWorkspace(root)` measures no core (2,201 expected); FR-GOV29, FR-GOV30, FR-GOV31 files missing |
| `scripts/test/deps.test.ts` | 617 | `scanWorkspace(<repository root>)` finds no `packages/` |
| `scripts/test/aliases.test.ts` | 62 | `sourceAliases(process.cwd())` finds no `packages/` |
| `scripts/test/reachability.test.ts` | 137, 142, 144 | lists `api/*.d.ts` at the root: passes vacuously once only `python/` and `rust/` remain there, then fails when they leave |
| `scripts/test/release-config.test.ts` | 9, 24 | `readdirSync('packages')`; expects the `.gitignore` line `packages/*/sbom.cdx.json` |
| `scripts/test/release-version.test.ts` | 22, 73, 104, 112 | `join(ROOT, 'packages', …)` |
| `scripts/test/sbom.test.ts` | 13 | `readFileSync('packages/core/package.json')` |
| `scripts/test/pack.test.ts` | 88, 121 | working-directory paths `packages/…` |
| `scripts/test/pack/smoke.test.ts` | 20, 44 | `packages/core` from the working directory |
| `scripts/test/usage-docs.test.ts` | 11–12, 20, 35 | `join(root, 'packages', …)` |
| `scripts/test/standards.test.ts` | 143, 152–153, 182 | `readPinned`, `checkStandards` and `runStandardsCheck` on the repository root, while its scratch repository (lines 69–90) pins the old shape for the same functions |
| `examples/guides.test.ts` | 26, 38 | after the move its root is `typescript/`, where `docs/guides/` is not |
| `examples/readme-blocks.test.ts` | 10, 14, 18 | `import … from '../scripts/lib/readme.ts'` no longer resolves; `writeBlocks(ROOT)` mixes the package READMEs and `docs/guides/` under one root |

`examples/trace-propagation/trace-propagation.test.ts:516` (`'../../packages/otel/src'`) keeps working only because `examples/` and `packages/` move together; any layout that separates them adds it to the list.

Plus the M15 gate itself, `scripts/test/m15-evidence.test.ts` (not hashed, but it states FR-LANG0): lines 40–49 (`referenceFiles()` under `packages/`), 89–92 (existence and hashes by key), 96–99 (`api/*.d.ts` listing), 101 (`measureWorkspace(root)`), 483 (red-evidence paths).

**The amendment proposed.** Each file above changes only where it turns an identity into a file: it imports `resolveReference` (section 2) or receives the TypeScript root. The fixtures stay byte-identical (their keys are identities), so the hashes of the moved files, whose contents do not change, still match. FR-LANG0 gains an `AMENDED` table of those sixteen test files, each with the decisions row that allows it, as FR-GOV0 already does for `m12-evidence.test.ts` and `m13-evidence.test.ts`; FR-RES0, FR-CTX0 and FR-GOV0 gain the files of their suites among them in their own `AMENDED` tables, with the same row. The frozen sources of `packages/*/src` and `packages/*/test` and the API snapshots do not change by one byte, and the pin stays `d93b935`: this is not a pin move.

**As implemented in stage 0.** A gate library that takes one directory reads it as a repository, and finds the TypeScript tree under its language root when that root holds `packages/` (section 3). So `deps.test.ts`, `aliases.test.ts` and `standards.test.ts`, which pass the repository root, keep working unchanged, and thirteen of the sixteen files are amended; each `AMENDED` table lists those thirteen where its suite holds them.

### 7. What is not decided here

Per-language guides (`docs/guides/` stays the reference's, linked from published READMEs), per-language changesets and release tooling, and the place of a future language's examples beyond "inside its directory".

## Alternatives rejected

- **(a) `typescript/`, `python/`, `rust/` at the root with shared `api/<language>/` and `examples/<language>/`.** Symmetric for the SDKs, but a language lives in three places, and the identities of section 2 stop being a single prefix (`api/core.d.ts` would become `api/typescript/core.d.ts`); `examples/trace-propagation` would lose its relative path to `packages/otel/src`, adding a frozen file to section 6. Its one advantage, `api/python` and `api/rust` not moving, saves 61 path lines.
- **(b) `sdks/<language>/…`.** Moves Python and Rust too: their tests reach `conformance/` by depth (`Path(__file__).parents[4]`, `CARGO_MANIFEST_DIR/../../conformance`), so about 660 more path lines change, inside 900 more files that would no longer be pure renames, for a prefix that says nothing a language name does not.
- **Per-language trees with their own tooling root (`typescript/package.json` as the Bun workspace root, `bun.lock` and `biome.json` inside).** The gates under `scripts/` would then have no `node_modules` above them (Node resolves upward from the importing file), so `scripts/` would need its own manifest and lockfile, a second install, and two copies of `typescript`, `vitest` and Biome to keep in step. The reason given in section 1 is cheaper.
- **Keeping `packages/` as a link to `typescript/packages/`.** It keeps every frozen test green with no amendment, but it is an orphan path by construction, double-counts files for tools that follow links, and does not exist on every file system contributors use.
- **Re-keying the fixtures and data to `typescript/…`.** It rewrites frozen fixtures and dated records to fit the move; section 2 gets the same result by reading the existing keys as relative identities.
- **Not moving `examples/` in this epic.** `examples/guides.test.ts` and `readme-blocks.test.ts` break either way (their root resolves `packages/`), and `trace-propagation` breaks if it stays; moving it costs one frozen file fewer.

## Consequences

- The tree states what lugos is: one directory per language, shared conformance, documents and gates.
- Sixteen frozen test files change in recorded, minimal ways; the evidence of M12 to M15 keeps its fixtures and its verdicts.
- Links of the published 0.9.0 archives into `main` stop resolving; the next release of each package carries the new `homepage` and `repository.directory`.
- `scripts/AGENTS.md`, `python/AGENTS.md`, `rust/AGENTS.md` and the root `AGENTS.md` change their paths in stage 2; `docs/context/glossary.md` gains *language root* (the directory a language's identities are relative to; not the repository root).
- Adding a language later: one directory with its workspace, `api/` and examples; its `LANGUAGE_ROOTS` entry, its `dependency-graph.json` key, its parity map and its gates.

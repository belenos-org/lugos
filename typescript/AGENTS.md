# AGENTS.md — typescript

Rules for the TypeScript implementation under `typescript/`, the reference ([ADR 0019](../docs/decisions/0019-symmetric-language-layout.md)): its packages under `packages/`, their API snapshots under `api/`, and the runnable examples under `examples/`, on top of the [root contract](../AGENTS.md). [packages/core/AGENTS.md](packages/core/AGENTS.md) and [packages/provider-http/AGENTS.md](packages/provider-http/AGENTS.md) add their own. They come from [ADR 0002](../docs/decisions/0002-core-runtime-and-provider-contract.md) (what the runtime does) and [ADR 0003](../docs/decisions/0003-code-and-test-architecture.md) (how the code is organised).

This file holds the rules of the former `packages/AGENTS.md` and `examples/AGENTS.md` (M17, ADR 0019); a reference to either one, such as `packages/AGENTS.md, Tests` in a frozen test, means the section of the same name here.

## Architecture: rules the checks cannot see

- **Layers.** Inside a package, `domain` (pure) comes before `ports` and `runtime` (in the provider, `mapping` before `transport`). Packages import each other only through their entry points and only along the edges of `dependency-graph.json`.
- **Expected outcomes are values.** Stop reasons, error tool results and `run.error` are values, and runtime code turns adapter failures into values at the port boundary. Throw only for configuration or programming errors (`LugosConfigError` and other `LugosError` subclasses with a stable `code`).
- **Extend through interfaces and functions, never subclassing.** Data that crosses a boundary (events, run state, records, errors) is `readonly` and JSON-safe, because it is serialized for resume and streamed to clients. `src/index.ts` and the other `exports` entries are the only barrel files.
- **Build only what a criterion needs.** Add no port, option, overload, generic parameter, module or abstraction that no criterion asks for. No global state and no `utils` or `helpers` modules. Each package has a size target in `scripts/lib/size.ts`; passing it is reported in the milestone's ADR.
- **ESM only**, with explicit `exports` and no side effect on import: no network, no timers, no global patching.

## Tests

The `implement` and `test` skills hold the full mechanics. These rules are specific to lugos, and also apply to tests in `examples/` and in the repository's `scripts/test/`:

- **One acceptance test per criterion.** It is named `<ID>: given …, when …, then …` and asserts that criterion's *then* clause through the package's entry points. A name claims coverage, and `check-criteria` checks only the name.
- **Stop when a test looks wrong.** If a test, criterion, contract case or check seems wrong, stop and report it. Never delete, skip, loosen or special-case to get green: a gamed test hides the defect it was written for.
- **Never stub what lugos does not own.** HTTP goes through `recordReplay` cassettes only; never assign `globalThis.fetch` or mock lugos's own modules. Test doubles exist only for lugos ports. Recorded cassettes change only by re-recording, which needs approval.
- **Contract suites define ports.** When an adapter fails a case, change the adapter. A port passes model output through unmodified: the loop handles invalid input.
- **Make code compile honestly.** No type assertion (`as T`), `any` or `@ts-ignore` to make code or tests compile; `as const` is fine. `@ts-expect-error` only asserts misuse.
- **Write for both runners.** Test files import from `vitest`, and the same file runs under `bun test` and Vitest on Node 22, 24 and 26. Use no runner-specific API.
- **Offline and deterministic.** The suite runs in `--network=none` containers under a suite-wide `denyNetwork()`. Time, ids and randomness come from `Clock`, `IdGen` and the seeded helpers of `@lugos/testing`.

### Usage tests document the SDK

A package's `test/usage/` holds its usage tests: the documentation of how an application uses the package (M10). `check-usage` enforces the first two rules.

- **Imports as an application.** Only `@lugos/*` entry points, `vitest`, `node:*` and third-party packages; never a relative path or a `src/` path. In the repository `@lugos/*` resolves to the built `dist/`, so run `bun run build` (or `tsc -b typescript/packages/<package>/tsconfig.build.json` from the repository root) after a source change; the `pack` stage runs the same files against the installed archives.
- **Every export is used or excluded.** Each export of each entry point is used by at least one usage test, of any package, or listed with a reason in `test/usage/exclusions.json` (`{ "<entry>": { "<name>": "<reason>" } }`).
- **A test is a page of documentation.** One user task per file; its name is a Given/When/Then title a reader understands without the code; its body is a complete program a reader can copy, with no helper hidden in another file; it shows the nominal case and the error a user meets most; it asserts what the application observes (events, results, errors and their `code`), never internals. Types are documented with `expectTypeOf` and `@ts-expect-error`.
- **Rationalising existing tests** follows the M10 guards (plan.md): a test is removed only when every fault it caught is still caught and every criterion ID it carries is carried elsewhere, and the package registry `docs/context/usage/<package>.md` records the decision. Removing a test for any other reason is still gaming the suite.
- **Fault catalogues.** The repository's `scripts/faults/<package>.json` lists planted faults (`id`, `file` under `src/`, a `find` text found exactly once, `replace`, the `guarantee` it breaks). `bun scripts/faults.ts <package> --out <report.json>` runs them in the Bun image, in a tree no one else is using.

## Public API and READMEs

- **API snapshot.** A diff in `typescript/api/<package>.d.ts` is a public-API change. Update that package's README and add a changeset in the same change, and say so in your summary. Classify the change with [docs/versioning.md](../docs/versioning.md): from 1.0.0 on, a breaking change needs a `major` changeset, and a new union member is `minor`.
- **Package READMEs** state the purpose, the install line, a minimal example, the API surface and the non-goals. Blocks tagged `ts runnable` are executed in CI, so keep them runnable.
- **Licence files.** Each package holds byte-identical copies of the root `LICENSE` and `LICENSE.fr`, listed in its `files`; every source file starts with the `SPDX-FileCopyrightText` line, then the `SPDX-License-Identifier: CECILL-C` line (`bun scripts/add-copyright.ts` adds them).

## Examples

The examples under `examples/` follow the test rules above too.

- **Examples are executed in CI.** Each folder runs offline through its test file; keep it runnable and keep its README in step with its code.
- **Examples use only entry points**, as an application would, and show the safe pattern: `write` and `external` tools behind approval, conversation ids derived from the user and the thread, never the thread alone.
- **Generated cassettes.** `reader-conversation/cassettes/` holds synthetic cassettes written by its `write-cassettes.ts`: change them only by running that generator in the pinned container, never by hand.
- **Live recordings.** `golden-live/` records against the real provider only through `scripts/ci-local.sh record-golden`, with the maintainer's approval and key. Its replay test runs on the recording of 2026-12-02; a new recording replaces every cassette and `report.json` together, with the same approval.
- **No secrets** in examples, cassettes or reports; project ids are replaced by `00000000-0000-4000-8000-000000000000`.

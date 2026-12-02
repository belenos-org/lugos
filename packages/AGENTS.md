# AGENTS.md — packages

Rules for every package under `packages/`, on top of the [root contract](../AGENTS.md). [core/AGENTS.md](core/AGENTS.md) and [provider-http/AGENTS.md](provider-http/AGENTS.md) add their own. They come from [ADR 0002](../docs/decisions/0002-core-runtime-and-provider-contract.md) (what the runtime does) and [ADR 0003](../docs/decisions/0003-code-and-test-architecture.md) (how the code is organised).

## Architecture: rules the checks cannot see

- **Layers.** Inside a package, `domain` (pure) comes before `ports` and `runtime` (in the provider, `mapping` before `transport`). Packages import each other only through their entry points and only along the edges of `dependency-graph.json`.
- **Expected outcomes are values.** Stop reasons, error tool results and `run.error` are values, and runtime code turns adapter failures into values at the port boundary. Throw only for configuration or programming errors (`LugosConfigError` and other `LugosError` subclasses with a stable `code`).
- **Extend through interfaces and functions, never subclassing.** Data that crosses a boundary (events, run state, records, errors) is `readonly` and JSON-safe, because it is serialized for resume and streamed to clients. `src/index.ts` and the other `exports` entries are the only barrel files.
- **Build only what a criterion needs.** Add no port, option, overload, generic parameter, module or abstraction that no criterion asks for. No global state and no `utils` or `helpers` modules. Each package has a size target in `scripts/lib/size.ts`; passing it is reported in the milestone's ADR.
- **ESM only**, with explicit `exports` and no side effect on import: no network, no timers, no global patching.

## Tests

The `implement` and `test` skills hold the full mechanics. These rules are specific to lugos, and also apply to tests in `examples/` and `scripts/test/`:

- **One acceptance test per criterion.** It is named `<ID>: given …, when …, then …` and asserts that criterion's *then* clause through the package's entry points. A name claims coverage, and `check-criteria` checks only the name.
- **Stop when a test looks wrong.** If a test, criterion, contract case or check seems wrong, stop and report it. Never delete, skip, loosen or special-case to get green: a gamed test hides the defect it was written for.
- **Never stub what lugos does not own.** HTTP goes through `recordReplay` cassettes only; never assign `globalThis.fetch` or mock lugos's own modules. Test doubles exist only for lugos ports. Recorded cassettes change only by re-recording, which needs approval.
- **Contract suites define ports.** When an adapter fails a case, change the adapter. A port passes model output through unmodified: the loop handles invalid input.
- **Make code compile honestly.** No type assertion (`as T`), `any` or `@ts-ignore` to make code or tests compile; `as const` is fine. `@ts-expect-error` only asserts misuse.
- **Write for both runners.** Test files import from `vitest`, and the same file runs under `bun test` and Vitest on Node 22, 24 and 26. Use no runner-specific API.
- **Offline and deterministic.** The suite runs in `--network=none` containers under a suite-wide `denyNetwork()`. Time, ids and randomness come from `Clock`, `IdGen` and the seeded helpers of `@lugos/testing`.

## Public API and READMEs

- **API snapshot.** A diff in `api/<package>.d.ts` is a public-API change. Update that package's README and add a changeset in the same change, and say so in your summary. Classify the change with [docs/versioning.md](../docs/versioning.md): from 1.0.0 on, a breaking change needs a `major` changeset, and a new union member is `minor`.
- **Package READMEs** state the purpose, the install line, a minimal example, the API surface and the non-goals. Blocks tagged `ts runnable` are executed in CI, so keep them runnable.
- **Licence files.** Each package holds byte-identical copies of the root `LICENSE` and `LICENSE.fr`, listed in its `files`; every source file starts with the `SPDX-FileCopyrightText` line, then the `SPDX-License-Identifier: CECILL-C` line (`bun scripts/add-copyright.ts` adds them).

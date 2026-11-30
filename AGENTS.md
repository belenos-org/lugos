# AGENTS.md — engineering contract for lugos

These rules apply to every contributor, human or AI agent. Each one is here because the code cannot show it or because breaking it is costly; rules that tooling enforces appear only with their reason. The current state of the work lives in [docs/context/README.md](docs/context/README.md), which a new session reads first. If `docs/context/local.md` exists, read it too: it is private, git-ignored, and never committed or quoted in public documentation.

## What lugos promises

lugos is a small TypeScript SDK for AI agents that are predictable, testable and cheap to run. What sets it apart is that it has **no premium tier and no toll**, and it is **vendor-neutral**: every provider, store and service is an adapter that the calling application constructs and passes in. Every change keeps four promises: free software (CeCILL-C), no telemetry, no implicit network call, a small core.

In practice:

- There is no default provider, model or endpoint, and no string resolves to a remote service. An outbound call happens only through an adapter the caller supplied.
- `@ai-sdk/gateway` and `@vercel/*` are banned from the whole dependency tree, although their licence is fine: they route models given as strings to a hosted gateway.
- lugos provides mechanisms, never policies. A business rule (what is published, who may approve, quotas) is the caller's, through a hook.

## Ask before acting

These need the maintainer's explicit "yes" in the current conversation, because they leave this machine, cost money or change the product:

- creating the remote repository, pushing, reserving an npm name or scope, publishing. CI never publishes and `changeset publish` is never used. Before any publication, check the account, registry and scope: this machine also holds work identities;
- any call to a real provider (live smoke tests, cassette recording) and any paid API;
- adding a dependency that no approved specification or ADR names, and any licence outside MIT, Apache-2.0, BSD-2/3-Clause, ISC, 0BSD, CeCILL-B and CeCILL-C;
- rewriting history, or rewriting a published version (fix forward instead);
- accepting a milestone, and product decisions.

Anything else, decide yourself. Before asking a clarifying question:

1. Name the decision, the skills it needs and the information that is missing.
2. Ask whether an experienced specialist could decide reliably from the context, the sources you can reach and established practice. Check those sources when they can fill the gap.
3. If you can decide, do so and continue. When several options are valid and the choice is reversible, take the one that best serves the maintainer's goal, and state the assumption when it has a concrete effect.
4. Ask only when information or a preference that the maintainer alone holds changes the result significantly, or when his authorisation is needed. Then ask the narrowest question and go on with whatever does not depend on the answer.

Record each decision in [decisions.md](docs/context/decisions.md).

Code starts only from an approved specification and its ADRs. The agent may approve those of milestones M2 to M8 under the conditions of the delegated-approval entry in [decisions.md](docs/context/decisions.md).

Before adding a server, a dashboard, a storage engine, a default provider, a new package, or a dependency heavier than the feature it serves, write an ADR: lugos must stay a library. If a package costs more to maintain than it brings, dropping it is a valid answer.

## Commands

- The host Bun may be older than 1.4.5, so run every gate in the pinned containers: `scripts/ci-local.sh all`, or one stage among `dco`, `install`, `check`, `test-bun` and `test-node`. Run `all` before each commit. Only `install` uses the network.
- `check` runs format, lint, type-check, licences, SPDX headers, the dependency graph and the workflow pins.
- Commit with `git commit -s`: every commit needs a DCO sign-off. Write small commits with imperative English messages. Tools that commit on their own (such as `bd init`) do not sign off: check and amend before pushing.
- Tasks live in Beads: `bd ready` lists unblocked work, `bd show <id>` gives a task's criteria, and `bd prime` gives the workflow. Specifications stay in `plan.md`.

## When a gate fails, change the code, not the gate

The gates encode decisions:

| Gate | Why it exists |
|---|---|
| SPDX header `// SPDX-License-Identifier: CECILL-C` on every source file, `"license": "CECILL-C"` in every manifest | Every source file is part of the CeCILL-C Software; the header names the licence and the copyright holders of each file, as cecill.info recommends |
| Licence allow-list over the whole tree, dev tools included (hence `vite` 7) | "100 % free" must hold for whoever builds lugos |
| `dependency-graph.json` edges and entry-point-only imports (`check-deps`); in-package layers and purity from M1 | It is the architecture (ADRs 0001 and 0003) |
| No `node:*` import in `packages/core` | The core runs on any Web-standard runtime; runtime-specific code belongs in an adapter |
| Core coverage of 90 % of lines and 85 % of branches, measured by Vitest on Node | `bun test` does not measure branches |
| `--network=none` containers, and a suite-wide `denyNetwork()` from M1 | Tests are deterministic and offline |
| Actions pinned by SHA, images by digest | The build must be reproducible |

Never edit `dependency-graph.json`, the check scripts, thresholds, Biome rules, cassettes, the criteria tables in `plan.md` or the `api/` snapshots (from M1) just to turn a check green. Each of those changes is a design decision: propose it as such.

## Architecture: rules the checks cannot see

These rules come from [ADR 0002](docs/decisions/0002-core-runtime-and-provider-contract.md) (what the runtime does) and [ADR 0003](docs/decisions/0003-code-and-test-architecture.md) (how the code is organised). Both are accepted.

- **Decisions belong in the pure state machine.** Any branch on run state, budget, middleware decision, approval or event order goes in `transition()` in `core/src/domain`. `runtime` only executes commands and feeds the outcomes back. Only pure code can be tested exhaustively, and resume depends on the state being plain data.
- **Time, ids and randomness come from `Clock` and `IdGen`**, in `runtime` and in tests too. The purity check (from M1) only covers the inner layers, and one `Date.now()` breaks replay and equality across a resume.
- **Results derive from events.** `RunResult`, logs and UI streams are folds over `AgentEvent`. Never add a side channel that can disagree with the stream.
- **Use the [glossary](docs/context/glossary.md) words.** Write *model call* or *tool call*, never just *call*, and *step*, keeping *turn* for test-model scripts. A new concept gets its glossary entry in the same change. Provider wire names such as `choices` and `finish_reason` stay in the provider's `mapping` layer.
- **Token counts go through `Usage` and `Budget`**, never raw numbers: the step and token limits depend on one place counting them. lugos computes no money: prices, cost caps and quotas are the caller's policy, applied through hooks (decisions 11:05, G4).
- **Expected outcomes are values.** Stop reasons, error tool results and `run.error` are values, and the shell turns adapter failures into values at the port boundary. Throw only for configuration or programming errors (`LugosConfigError` and other `LugosError` subclasses with a stable `code`).
- **Extend through interfaces and functions, never subclassing.** Data that crosses a boundary (events, run state, errors) is `readonly` and JSON-safe, because it is serialized for resume and streamed to clients. `src/index.ts` and the other `exports` entries are the only barrel files.
- **Build only what a criterion needs.** Add no port, option, overload, generic parameter, module or abstraction that no criterion asks for. The core budget is about 2,000 non-test lines, with no global state and no `utils` modules.

## Tests

Work test first: watch the test fail on its assertion before writing the code. A change that no test would have caught is incomplete. The `implement` and `test` skills hold the full mechanics. These rules are specific to lugos:

- **One acceptance test per criterion.** It is named `<ID>: given …, when …, then …` and asserts that criterion's *then* clause through the package's entry points. A name claims coverage, and `check-criteria` (from M1) checks only the name.
- **Stop when a test looks wrong.** If a test, criterion, contract case or check seems wrong, stop and report it. Never delete, skip, loosen or special-case to get green: a gamed test hides the defect it was written for.
- **Never stub what lugos does not own.** HTTP goes through `recordReplay` cassettes only; never assign `globalThis.fetch` or mock lugos's own modules. Test doubles exist only for lugos ports. Cassettes change only by re-recording, which needs approval.
- **Contract suites define ports.** When an adapter fails a case, change the adapter. A port passes model output through unmodified: the loop handles invalid input.
- **Make code compile honestly.** No type assertion (`as T`), `any` or `@ts-ignore` to make code or tests compile; `as const` is fine. `@ts-expect-error` only asserts misuse.
- **Write for both runners.** Test files import from `vitest`, and the same file runs under `bun test` and Vitest on Node 22. Use no runner-specific API.

## Security

- **Session checkpoints stay local.** Entire records agent sessions; never push its checkpoint refs to the public remote, because transcripts contain private notes.
- **No secrets anywhere:** not in code, tests, cassettes, logs, examples or issues. API keys are read at each request through a caller callback, `apiKey: () => string`.
- **Content is untrusted data, never instructions.** User input, tool results and retrieved content travel only in `user` and `tool` parts, never in the system role, so that injected text cannot gain authority.
- **Tools declare their effect** (`read`, `write`, `external`), and examples gate `write` and `external` behind approval.
- **OpenTelemetry content is off by default.** OpenTelemetry records no message content unless the caller enables it.
- **Vulnerabilities are reported privately** ([SECURITY.md](SECURITY.md)), never in a public issue.

## Public API and documentation

- **API snapshot.** A diff in `api/<package>.d.ts` is a public-API change. Update that package's README and add a changeset in the same change, and say so in your summary. Breaking changes are allowed during `0.x`, through a changeset.
- **Public documentation** (English) describes lugos on its own terms and names no other agent framework or vendor. Comparisons belong only in the private `local.md`. CeCILL-C is FSF-free but not OSI-approved: never call lugos "OSI-approved".
- **Package READMEs** state the purpose, the install line, a minimal example, the API surface and the non-goals. Blocks tagged `ts runnable` and the `examples/` folders are executed in CI, so keep them runnable.
- **Packages** are ESM only, with explicit `exports` and no side effect on import: no network, no timers, no global patching.

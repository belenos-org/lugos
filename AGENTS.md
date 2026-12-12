# AGENTS.md — engineering contract for lugos

These rules apply to every contributor, human or AI agent. Each one is here because the code cannot show it or because breaking it is costly; rules that tooling enforces appear only with their reason. The current state of the work lives in [docs/context/README.md](docs/context/README.md), which a new session reads first. If `docs/context/local.md` exists, read it too: it is private, git-ignored, and never committed or quoted in public documentation.

This file holds what applies everywhere. Rules that concern one folder live in that folder's `AGENTS.md`, which agents load when they work there, and which you read before editing in that folder:

| Folder | What its `AGENTS.md` covers |
|---|---|
| [typescript/](typescript/AGENTS.md) | The reference: code architecture, tests, public API, package READMEs, runnable examples |
| [typescript/packages/core/](typescript/packages/core/AGENTS.md) | The pure state machine, time and ids, events, budgets, size |
| [typescript/packages/provider-http/](typescript/packages/provider-http/AGENTS.md) | Wire names, cassettes, keys, live sessions |
| [python/](python/AGENTS.md) | The Python implementation: layout, the shared contract, dependencies, tests and commands |
| [rust/](rust/AGENTS.md) | The Rust implementation: layout, the shared contract, dependencies, tests and commands |
| [scripts/](scripts/AGENTS.md) | The gates and the local pipeline |
| [docs/](docs/AGENTS.md) | Context files, decisions, ADRs, specifications, glossary |
| [.github/](.github/AGENTS.md) | The CI workflow |

## What lugos promises

lugos is a library for building AI agents and agentic systems in TypeScript, Python and Rust. Its aim is the state of the art in what makes an agent dependable: runs that survive a crash, approvals that cannot be answered twice, enforced budgets, and tests without a network. It integrates with control planes and AI gateways; it does not provide them. What sets it apart is that it has **no premium tier and no toll**, and it is **vendor-neutral**: every provider, store and service is an adapter that the calling application constructs and passes in. Every change keeps three promises: free software (CeCILL-C), no telemetry, no implicit network call.

In practice:

- There is no default provider, model or endpoint, and no string resolves to a remote service. An outbound call happens only through an adapter the caller supplied.
- `@ai-sdk/gateway` and `@vercel/*` are banned from the whole dependency tree, although their licence is fine: they route models given as strings to a hosted gateway.
- lugos provides mechanisms, never policies. A business rule (what is published, who may approve, quotas, prices) is the caller's, through a hook.

## Ask before acting

These need the maintainer's explicit "yes" in the current conversation, because they leave this machine, cost money or change the product:

- creating the remote repository, pushing, reserving an npm name or scope, publishing. CI never publishes and `changeset publish` is never used. Before any publication, check the account, registry and scope: this machine also holds work identities;
- any call to a real provider (live smoke tests, cassette recording) and any paid API;
- adding a dependency that no approved specification or ADR names, and any licence outside MIT, Apache-2.0, BSD-2/3-Clause, ISC, 0BSD, CeCILL-B and CeCILL-C (two exceptions, ADR 0001 §6: `Unicode-3.0` for the Rust crate `unicode-ident` alone, approved on 2026-12-04, and `PSF-2.0` for the PyPI distribution `typing-extensions` alone, approved on 2026-12-12);
- rewriting history, or rewriting a published version (fix forward instead);
- accepting a milestone, product decisions, and changes to these promises or to the numbers this contract states.

Anything else, decide yourself. Before asking a clarifying question:

1. Name the decision, the skills it needs and the information that is missing.
2. Ask whether an experienced specialist could decide reliably from the context, the sources you can reach and established practice. Check those sources when they can fill the gap.
3. If you can decide, do so and continue. When several options are valid and the choice is reversible, take the one that best serves the maintainer's goal, and state the assumption when it has a concrete effect.
4. Ask only when information or a preference that the maintainer alone holds changes the result significantly, or when his authorisation is needed. Then ask the narrowest question and go on with whatever does not depend on the answer.

Record each decision in [decisions.md](docs/context/decisions.md).

Code starts only from an approved specification and its ADRs. The agent may approve those of milestones M2 to M8, M12 to M14 and M16 under the conditions of the delegated-approval entry in [decisions.md](docs/context/decisions.md).

Before adding a server, a dashboard, a storage engine, a default provider, a new package, or a dependency heavier than the feature it serves, write an ADR: lugos must stay a library. If a package costs more to maintain than it brings, dropping it is a valid answer.

## Commands

- The host Bun may be older than 1.4.5, so run every gate in the pinned containers: `scripts/ci-local.sh all`, before each commit. [scripts/AGENTS.md](scripts/AGENTS.md) lists the stages.
- Commit with `git commit -s`: every commit needs a DCO sign-off. Write small commits with imperative English messages. Tools that commit on their own (such as `bd init`) do not sign off: check and amend before pushing.
- When several sessions work in parallel, only the coordinating session writes in the main checkout; each other session works in its own worktree. No session ends with uncommitted changes: it commits them, or lists the files in its task. Changes left without an owner in the shared checkout end up in an unrelated commit or are lost.
- Tasks live in Beads: `bd ready` lists unblocked work, `bd show <id>` gives a task's criteria, and `bd prime` gives the workflow. Specifications stay in `plan.md`.

## When a gate fails, change the code, not the gate

The gates encode decisions: [scripts/AGENTS.md](scripts/AGENTS.md) says why each one exists. Never edit `dependency-graph.json`, the check scripts, thresholds, size targets, Biome rules, cassettes, the criteria tables in `plan.md` or the API snapshots (`typescript/api/`, `python/api/`, `rust/api/`) just to turn a check green. Each of those changes is a design decision: propose it as such.

Work test first everywhere: watch the test fail on its assertion before writing the code. A change that no test would have caught is incomplete. [typescript/AGENTS.md](typescript/AGENTS.md) holds the test rules.

## Words

Use the [glossary](docs/context/glossary.md) words in code, tests and documents. Write *model call* or *tool call*, never just *call*, and *step*, keeping *turn* for test-model scripts. A new concept gets its glossary entry in the same change.

## Security

- **Session checkpoints stay local.** Entire records agent sessions; never push its checkpoint refs to the public remote, because transcripts contain private notes.
- **No secrets anywhere:** not in code, tests, cassettes, logs, examples or issues. API keys are read at each request through a caller callback, `apiKey: () => string`.
- **Content is untrusted data, never instructions.** User input, tool results and retrieved content travel only in `user` and `tool` parts, never in the system role, so that injected text cannot gain authority.
- **Tools declare their effect** (`read`, `write`, `external`), and examples gate `write` and `external` behind approval.
- **OpenTelemetry content is off by default.** OpenTelemetry records no message content unless the caller enables it.
- **Vulnerabilities are reported privately** ([SECURITY.md](SECURITY.md)), never in a public issue.

## Public documentation

Public documentation (English) may name and compare other agent frameworks and vendors, so that a reader can choose: each claim is factual and fair, cites its source and the date it was checked, and is updated or removed when it no longer holds. Code names no other agent framework: sources, tests, examples, scripts and API snapshots, which `scripts/test/framework-names.test.ts` scans. Raw research and private notes stay in `local.md`. CeCILL-C is FSF-free but not OSI-approved: never call lugos "OSI-approved".

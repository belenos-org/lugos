# Session context — start here

This folder gives a new working session (human or AI agent) everything it needs to build lugos without access to the conversations that produced it. Read it in this order:

1. [../../AGENTS.md](../../AGENTS.md) — the engineering contract (non-negotiable rules).
2. [decisions.md](decisions.md) — what the maintainer has decided, with dates. These decisions are not to be reopened without asking.
3. [requirements.md](requirements.md) — what the first consumer needs, and what is out of scope.
4. [design.md](design.md) — the package design, the build-versus-reuse choices and the event model. The words used in code and docs are defined in [glossary.md](glossary.md).
5. [facts.md](facts.md) — external facts verified on 2026-11-29 (dependency versions and licences, provider API), plus what remains unverified.
6. [plan.md](plan.md) — milestones, exit criteria, effort, abandonment criteria and the detailed M0 task list.
7. [environment.md](environment.md) — machine, toolchain, identities, and what needs explicit approval.
8. `local.md`, if present. It is git-ignored and holds private research notes and local paths. It is never committed.

## Current state (2026-11-30, 04:00 CET)

- **M0, M1 and M2 are done and accepted.** The public repository is `github.com/bioinfornatics/lugos`; CI is green on every push. The M1 live smoke test (T14) passed. **The maintainer accepted M2 on 2026-11-30 at 01:53**, after an independent judge (accept with findings, 75/100), the fixes of F1 to F5 and a delta judge.
- **M3 (the MVP for the first consumer) is implemented.** Its specification is in [plan.md](plan.md) and its design in [ADR 0006](../decisions/0006-protocols-and-elysia.md). Tasks T1 to T8 are done: `@lugos/ag-ui`, `@lugos/a2ui`, `@lugos/elysia`, the grounding guard of `@lugos/rag`, approval records that carry the tool's effect and the request's reason (closes `lugos-9rz`), the agent check of `resumeOptions`, and the examples `reader-conversation` and `summary-to-validate`. All 28 criteria have passing acceptance tests and every gate is green. T9 is done: M3 is `in exit`. An independent judge accepted it with findings (70/100, no blocking finding); F1 to F5 are fixed. **The maintainer accepted M3 on 2026-11-30 at 08:01.** Q1 is settled (option A: the Nuxt page is tested in the consumer's repository). Still open: T10, the live golden-set recording approved under Q2.
- **Pending the maintainer** (ADR 0006): Q1 (reword the Nuxt exit criterion), Q2 (one live recording of the golden set, to measure abstention on real answers) and Q3 (follow-up questions in the reader conversation). The specification works with the safe defaults. **T10**, the live recording and its replay test, waits for Q2.
- **Follow-ups** in Beads: `lugos-lbm` (the evals cited accessor should see the run's events, so the reader example no longer rewrites `output` to score its surfaces), `lugos-hxd` (the core exports `isToolError`), `lugos-8hx` (`LICENSE` files in the packages before publication).
- **Settled on 2026-11-30:** the npm scope is `@lugos`, reserved by the maintainer; the MVP is M0 to M3 ([decisions.md](decisions.md), 01:53).
- **Tasks live in Beads**: run `bd ready`. Every gate runs with `scripts/ci-local.sh all`.
- **Tools.** Beads tracks tasks (prefix `lugos`). Entire records agent sessions as local checkpoints, never pushed.
- **Delegation.** The agent approves the specifications and ADRs of M2 to M8 and works autonomously under the rule in [decisions.md](decisions.md) (22:08). The maintainer keeps what `AGENTS.md` reserves to him.

## Who decides

The maintainer is Jonathan Mercier. Product, licence, naming and publication decisions are his. Anything that leaves this machine needs his explicit approval in the current conversation: creating a remote repository, pushing, reserving an npm name or scope, publishing, or spending money on an API. See [environment.md](environment.md#actions-that-need-explicit-approval).

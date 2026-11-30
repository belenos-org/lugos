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

## Current state (2026-11-30, 03:30 CET)

- **M0 and M1 are done and accepted.** The public repository is `github.com/bioinfornatics/lugos`; CI is green on every push. The M1 live smoke test (T14) passed.
- **M2 is implemented.** Tasks T1 to T9 are done: `@lugos/tools`, `@lugos/rag`, `@lugos/hitl`, the scorers and golden-set reports of `@lugos/evals`, the new `@lugos/testing` helpers, provider authentication modes ([ADR 0005](../decisions/0005-provider-authentication.md)) and the offline golden set in `examples/golden-set`. All 34 criteria have passing acceptance tests and every gate is green. T10 is done: the documentation is in sync and the M2 status is `in exit`. An independent judge accepted it with findings (75/100); the findings F1 to F5 are fixed and a delta judge confirmed the fixes. **M2 now waits for the maintainer's acceptance.**
- **Follow-ups** in Beads: `lugos-9rz` (approval records carry the tool's effect and the request's reason), `lugos-hxd` (the core exports `isToolError`), `lugos-8hx` (`LICENSE` files in the packages before publication).
- **Open questions** 2 (when to reserve the npm scope) and 3 (whether the MVP is M1 to M3) in [decisions.md](decisions.md) are still open.
- **Tasks live in Beads**: run `bd ready`. Every gate runs with `scripts/ci-local.sh all`.
- **Tools.** Beads tracks tasks (prefix `lugos`). Entire records agent sessions as local checkpoints, never pushed.
- **Delegation.** The agent approves the specifications and ADRs of M2 to M8 and works autonomously under the rule in [decisions.md](decisions.md) (22:08). The maintainer keeps what `AGENTS.md` reserves to him.

## Who decides

The maintainer is Jonathan Mercier. Product, licence, naming and publication decisions are his. Anything that leaves this machine needs his explicit approval in the current conversation: creating a remote repository, pushing, reserving an npm name or scope, publishing, or spending money on an API. See [environment.md](environment.md#actions-that-need-explicit-approval).

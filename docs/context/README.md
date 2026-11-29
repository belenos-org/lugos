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

## Current state (2026-11-29, 19:50 CET)

- **Repository.** It is local only: branch `main`, no remote yet. The public GitHub repository (`bioinfornatics`) waits for the maintainer's explicit "yes" (M0 task T7).
- **Foundations.** [ADR 0001](../decisions/0001-foundations.md) records them and was accepted on 2026-11-29 at 17:45.
- **M0 tasks T1 to T6 are done** (see [plan.md](plan.md#m0--specification-approved-by-the-maintainer-on-2026-11-29-at-1726)):
  - a Bun workspace with a placeholder `packages/core`;
  - Biome, TypeScript 7 and Vitest;
  - licence, SPDX, dependency-graph, workflow and DCO checks;
  - `SECURITY.md`, `CONTRIBUTING.md`, `CODEOWNERS` and Changesets;
  - the GitHub Actions workflow.
- **Every gate runs with `scripts/ci-local.sh all`** (podman, pinned images, offline after install).
- **Review.** An independent fresh-context judge accepted M0 at `281c8b8` (rubric `slice-acceptance` v1.1.0, 75/100, no blocking finding). It confirmed the acceptance after the hardening commit `6b863b9`.
- **Known limits, to handle in M1:**
  - the import scanner also reads comments;
  - images must be declared in `*_IMAGE` variables to be checked;
  - the evidence for `changeset status` and for the ignored `local.md` is produced on the host, not by `ci-local.sh`.
- **Next steps.**
  - The maintainer accepts the M0 report.
  - T7: create the public GitHub repository and observe the first green CI run, after the maintainer's explicit "yes".
  - M1 (core, testing, provider): Research and Plan are done. The [M1 specification](plan.md#m1--specification-proposed-on-2026-11-29), [ADR 0002](../decisions/0002-core-runtime-and-provider-contract.md) (runtime and provider contract) and [ADR 0003](../decisions/0003-code-and-test-architecture.md) (code and test architecture) are proposed and wait for approval before any M1 code.
- **Delegation (19:33).** The agent approves the specifications and ADRs of M2 to M8 under the conditions in [decisions.md](decisions.md). The maintainer keeps milestone acceptance, anything that leaves this machine, paid calls, out-of-policy dependencies and product decisions.
- **Tracker.** lugos uses no issue tracker yet: milestones and tasks live in `plan.md`. "M0", "M1"… are milestone labels, not ticket ids.

## Who decides

The maintainer is Jonathan Mercier. Product, licence, naming and publication decisions are his. Anything that leaves this machine needs his explicit approval in the current conversation: creating a remote repository, pushing, reserving an npm name or scope, publishing, or spending money on an API. See [environment.md](environment.md#actions-that-need-explicit-approval).

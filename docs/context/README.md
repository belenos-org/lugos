# Session context — start here

This folder gives a new working session (human or AI agent) everything it needs to build lugos without access to the conversations that produced it. Read it in this order:

1. [../../AGENTS.md](../../AGENTS.md) — the engineering contract (non-negotiable rules), with an `AGENTS.md` in each folder for the rules that concern it.
2. [decisions.md](decisions.md) — what the maintainer has decided, with dates. These decisions are not to be reopened without asking.
3. [requirements.md](requirements.md) — what the first consumer needs, and what is out of scope.
4. [design.md](design.md) — the package design, the build-versus-reuse choices and the event model. The words used in code and docs are defined in [glossary.md](glossary.md).
5. [facts.md](facts.md) — external facts verified on 2026-11-29 (dependency versions and licences, provider API), plus what remains unverified.
6. [plan.md](plan.md) — milestones, exit criteria, effort, abandonment criteria and the detailed M0 task list.
7. [environment.md](environment.md) — machine, toolchain, identities, and what needs explicit approval.
8. `local.md`, if present. It is git-ignored and holds private research notes and local paths. It is never committed.

## Current state (2026-12-02, 07:30 CET)

- **M0 to M5 are done and accepted.** The public repository is `github.com/belenos-org/lugos` (transferred from the personal account on 2026-12-01); CI is green on every push. The maintainer accepted M2 and M3 on 2026-11-30 (01:53 and 08:01) and M4 the same day at 16:31, and M5 on 2026-12-01 at 21:53. The npm organisation `@lugos` exists on npmjs.com (created by the maintainer on 2026-12-01; nothing published); the MVP is M0 to M3 ([decisions.md](decisions.md), 01:53).
- **M5 (durable runs) is accepted.** Its specification is in [plan.md](plan.md#m5--specification) and its design in [ADR 0008](../decisions/0008-durable-runs.md), with its amendment of 2026-12-01. Tasks T2a to T8 are committed: run store and save port types, save points, `lease_lost` and `run_store_failed`, idempotency keys and `idempotent` (T2a); recovery from every save point, the tool journal, unknown outcomes and the attempt rule (T2b); `runStoreContract` and the new `conversationStoreContract` and `approvalStoreContract` cases (T3a, T3b); `runStatus`, `mcpTaskStatus` and `a2aTaskState` (T4); the durable desk, `memoryRunStore` and leases (T5); the kill-point outer checks green (T6); durable runs, unrecorded interrupts and unknown outcomes in `@lugos/ag-ui` (T7) and `@lugos/elysia` (T8). T9 synced the root README and the glossary and set the M5 status to `in exit`; the independent judge accepted it with findings (75/100), fixed with tests, and `check-criteria` covers its 33 criteria.
- **Next: M6 (`@lugos/mcp` and `@lugos/otel`).** The research is done (2026-12-01); its reports are private, in the git-ignored `docs/context/local/m6/` (`mcp.md`, `otel.md`, `seams.md`, and the offline SDK experiments in `mcp-smoke/`). The [M6 specification](plan.md#m6--specification) and [ADR 0010](../decisions/0010-mcp-client-and-otel.md) are **proposed** (2026-12-02): an independent review ("revise") and a delta review ("approve with changes") are applied (decisions, 2 Dec). **Waiting on the maintainer:** a yes for four dependencies (D1 `@modelcontextprotocol/client` 2.4.0 with zod at runtime, for `@lugos/mcp`; D2 `@modelcontextprotocol/server` 2.4.0, dev only; D3 `@opentelemetry/api` `^1.9.0` as a peer of `@lugos/otel`, 1.10.0 for tests; D4 `@opentelemetry/sdk-trace` 3.1.1, dev only). On that yes the agent approves the specification and the ADR under the delegation and starts T1; no M6 code before. Also open for the maintainer: whether `check-spdx` should skip git-ignored files (it read the private copies of the experiment scripts on 2026-12-01; they are kept as `.txt` meanwhile).
- **Sizes.** [ADR 0009](../decisions/0009-core-size-target.md) is accepted (2026-12-01, 08:10): the core target is 2,300 non-test lines; the core stands at 2,017, and M6 to M8 may add at most 250. The `hitl` target is 900 (ADR 0008, amendment of 2026-12-01); it stands at 878, and the placement review before M8 weighs moving the durable desk out of `hitl`.
- **Open items for the maintainer.**
  - **Q1, `lugos-1n9`: done** (2026-12-02, run by the maintainer). Scaleway honours `max_tokens` and `max_completion_tokens` alike and enforces `tool_choice: "required"`; `maxTokensField` keeps its default `'max_tokens'` ([decisions.md](decisions.md), 2 Dec) and `lugos-1n9` is closed.
  - **Q2, the golden-set recording: done** (2026-12-02, run by the maintainer): 10 of 10 out-of-corpus questions abstained, no false abstention, no draft cited, about 0.008 €; `examples/golden-live/golden-live.test.ts` now replays it offline in CI.
  - **M6 dependencies D1 to D4** (see Next).
- **Tasks live in Beads**: run `bd ready`. Every gate runs with `scripts/ci-local.sh all`.
- **Tools.** Beads tracks tasks (prefix `lugos`). Entire records agent sessions as local checkpoints, never pushed.
- **Delegation.** The agent approves the specifications and ADRs of M2 to M8 and works autonomously under the rule in [decisions.md](decisions.md) (22:08). The maintainer keeps what `AGENTS.md` reserves to him.

## Who decides

The maintainer is Jonathan Mercier. Product, licence, naming and publication decisions are his. Anything that leaves this machine needs his explicit approval in the current conversation: creating a remote repository, pushing, reserving an npm name or scope, publishing, or spending money on an API. See [environment.md](environment.md#actions-that-need-explicit-approval).

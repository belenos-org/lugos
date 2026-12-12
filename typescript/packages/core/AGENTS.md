# AGENTS.md — @lugos/core

Rules for the core, on top of the [root contract](../../../AGENTS.md) and the [TypeScript rules](../../AGENTS.md).

- **Decisions belong in the pure state machine.** Any branch on run state, budget, middleware decision, approval, conversation, save point or event order goes in `transition()` in `src/domain`. `src/runtime` only executes commands and feeds the outcomes back. Only pure code can be tested exhaustively, and resume and recovery depend on the state being plain data.
- **Time, ids and randomness come from `Clock` and `IdGen`**, in `runtime` and in tests too. The purity check covers only the inner layers, and one `Date.now()` breaks replay and equality across a resume.
- **Results derive from events.** `RunResult`, logs and UI streams are folds over `AgentEvent`. Never add a side channel that can disagree with the stream.
- **Token counts go through `Usage` and `Budget`**, never raw numbers: the step and token limits depend on one place counting them. The core computes no money: prices, cost caps and quotas are the caller's policy, applied through hooks that see `ctx.usage`.
- **Ports in the core are types only.** Adapters implement them in other packages; the core never imports an adapter.
- **No `node:*` import.** The core runs on any Web-standard runtime; runtime-specific code belongs in an adapter.
- **Coverage.** At least 90 % of lines and 85 % of branches, measured by Vitest on Node: `bun test` does not measure branches.
- **Size.** At most 2,650 non-test lines, tripwire included, since 2026-12-12 (decisions, 12 Dec, "Maintainer: M24 sizes of testing and core"); it was 2,420 ([ADR 0009](../../../docs/decisions/0009-core-size-target.md); 2,300 until [ADR 0025](../../../docs/decisions/0025-multimodal-message-parts.md) §11 raised it for M20, with an M20 tripwire at 2,400). Each milestone's ADR caps its core growth and sets a tripwire; when a task trips it, stop and report: the target is revisited by an ADR, never met by compressing code. Remove real duplication; leave formatting alone.

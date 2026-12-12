# ADR 0009 — Core size target

- **Status:** Accepted by the maintainer on 2026-12-01 ("oui change la taille AGENTS.md"). Proposed by the agent on 2026-11-30 and reviewed independently (approve with changes, all applied).
- **Decider:** the maintainer, on the agent's proposal, because AGENTS.md states the core budget and "a small core" is one of lugos's promises.
- **Amended on 2026-12-12 (maintainer):** "a small core" is no longer one of lugos's promises ([decisions](../context/decisions.md), 12 Dec, "Maintainer: the promise of a small core removed"). The size targets stay as they are, an engineering rule that this ADR and its amendments set: where this ADR calls the size a promise, read a target.
- **Sources:** [AGENTS.md](../../AGENTS.md) ("The core budget is about 2,000 non-test lines"), [design.md](../context/design.md#package-boundaries-and-dependency-budget), [ADR 0003](0003-code-and-test-architecture.md) (decisions in the pure `transition()`), [ADR 0007](0007-trusted-conversation.md) section 10, [ADR 0008](0008-durable-runs.md) sections 9 and 10, `scripts/lib/size.ts` and `scripts/report-size.ts`, the M5 T2a report and its independent review of 2026-11-30.

## Context

The core's size target is 2,000 non-test lines. It was set in M0 as a signal of smallness, before the scope of the core was known. `report-size` reports it and warns when it is passed; it does not fail the build, so the target works through review and through the tripwires that milestone ADRs set.

| Point | Core lines | Main additions |
|---|---|---|
| M3 exit | 1,547 | the state machine, budgets, events, cancellation, middleware decisions, approval requests with their effect and reason |
| After the review fixes and G4 | 1,555 | incomplete replies, abortable hooks, the flat work stack; money removed |
| M4 exit | 1,750 | tool choice and the end tool, held text, conversations, elicitation |
| M5 T2a | 1,903 | run store types, save points, idempotency keys |

ADR 0008 capped M5's core growth at 200 lines, with a tripwire: if T2a alone added more than 110 lines, work stops and the target is revisited by an ADR, "never met by compressing code". T2a added 153:

- about 57 lines of types, of which about 35 are `RunStore`, `RunRecord`, `RunWrite` and `Lease`, **type-only port declarations the core never imports**; with the approval store, vector, embedding and transcription ports, about 150 core lines (8 %) are such declarations. They stay in the core because the core is the contract every adapter depends on (ADR 0004: type-only ports in the core), and moving them would add a package edge to every adapter;
- 51 in `transition()`, 20 in the shell, 13 in `defineAgent`, 8 in the run state, and about 13 of Biome splitting long lines.

The independent review found about 8 to 10 lines of real duplication in T2a (the save point named twice in each checkpoint, three hand-built "finish and emit `run.finished`" sequences) and one of ADR 0008's "what gives way" items not yet applied (recompute `saved.worstCase` instead of storing it, about 2 lines). T2b applies them. Even so, T2b still has to add recovery from each save point, the split tool step, the journal look-up and the unknown outcome: ADR 0008 estimated 80 lines, T2a ran at about 1.4 times its estimate, so about 110, which passes 2,000.

Caps were raised mid-milestone twice in a row (M4: 180 to 230; M5: now). Estimates were made per feature from the ADR's prose, without counting types and the shell dispatch each feature needs.

## Decision

1. **The core target becomes 2,300 non-test lines.** AGENTS.md's rule reads "The core budget is about 2,300 non-test lines (ADR 0009)".
2. **M5's core growth is capped at 280 lines** (1,750 to 2,030 at most). The core owner stops and reports if the core passes **1,990 lines** during T2b, before going on.
3. **M6 to M8 together may add at most 250 core lines**, from M5's exit, and never past 2,300. The one known need is the interrupt raised from inside a running tool call (ADR 0008, section 9), which has no estimate yet: M6's ADR makes it, **counting types, the shell dispatch and the run-state fields**, not only the decision, and applies a factor of 1.4 learned from M4 and M5. Anything else those milestones need goes in their own packages, as their scope already says.
4. **Splitting the core's domain (state machine and types) from its runtime (the shell) into two packages is reviewed at M8**, together with the planned review of where the durable code lives (ADR 0008, section 10), and decided by whether a consumer needs the domain without the runtime, not by a line count: a split moves lines between packages and does not shrink what users install. After `1.0` it would be a breaking change.

## Why this is right

- **The additions in `transition()` are decisions, and decisions belong in the pure state machine** (ADR 0003). Moving the journal look-up, the unknown-outcome rule or the attempt rule into `@lugos/hitl` would split one decision across two packages and make it untestable as data.
- **Compressing code is ruled out** by ADR 0008 section 9: it trades readability, the reason for a small core, for a number. Real duplication is removed (T2b), formatting is not.
- **2,300 lines still says "small"**: strict TypeScript with no runtime dependency, readable end to end in an afternoon, of which about 150 lines are port declarations.

## Alternatives rejected

- **Keep 2,000 and cut M5's scope.** The exit criteria (no write tool executed twice at any kill point, stranded claims recoverable) need everything T2b adds.
- **2,400 lines.** With M6 to M8 capped at 250 from at most 2,030, the core cannot exceed 2,280 before `1.0`; a ceiling of 2,400 could never fire.
- **Split the core package now.** A package, a graph edge and API churn across every adapter before `1.0`, for no consumer need yet (decision 4).
- **Move the type-only ports out of the core.** Every adapter would gain a dependency edge; the ports are the core's contract.

## Consequences

- Applied on 2026-12-01: `scripts/lib/size.ts` and `scripts/test/size.test.ts` read `core: 2300`; `design.md` (core row) reads "≤ 2,300 LOC (ADR 0009)"; AGENTS.md as in decision 1; the M5 specification's NFR-3 and rules, ADR 0008 section 9 (line 230), section 10 (the size table) and its line 359 read the 280-line cap, the 1,990-line stop and the 2,300 target.
- T2b, held locally until the answer, lands after it (core 2,017 lines, below the 2,030 cap).

## Amendment 2026-12-02: milestones renumbered

*Milestones renumbered on 2026-12-02 (decisions, 12:57):* the maintainer inserted M8, an open model boundary ([ADR 0012](0012-open-model-boundary.md)), before `1.0`, which becomes **M9**. Decision 3's cap of 250 core lines for "M6 to M8" now covers M6 to M9 (`1.0`), with ADR 0012's at most 40 lines for the new M8 inside it; decision 4's review of a core split happens at M9.

## Amendment 2026-12-07: M16

*M16 (decisions, 7 Dec, "Maintainer: M16 sizes"):* the maintainer set no per-milestone core cap for M16 ("relève la taille core TypeScript à 2300 lignes"): the core may grow up to this ADR's 2,300-line target. The tripwire is 2,250 lines, the agent's reversible assumption, since the answer named none ([ADR 0020](0020-pin-window-and-follow-ups.md), section 9).

## Amendment 2026-12-12: M24

*M24 (decisions, 12 Dec, "Maintainer: M24 sizes of testing and core"):* the maintainer raised the core target from 2,420 (tripwire 2,400, [ADR 0025](0025-multimodal-message-parts.md) §11) to **2,650**, the tripwire equal to the target: "Oui aux deux limites : testing 3 200 et core 2 650". The reason is `authorize` and the parties of a run (M24 T4), whose prototype measured 2,533 lines without the parties. It is a limit, not a goal. `scripts/lib/size.ts` takes the number with the first core file that M24 changes, since FR-LANG0 compares the targets of unchanged packages with the pin record.

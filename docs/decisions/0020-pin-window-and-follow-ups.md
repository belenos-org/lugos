# ADR 0020 — The pin window, and the follow-ups of M13 to M15 (M16)

- **Status:** Proposed (2026-12-07), revised the same day after independent review 1 ("approvable after changes": B1 to B4 and N1 to N13, applied; a delta review follows). The agent may approve it under the delegation (M16 is in its range: decisions, 4 Dec, "M15 approved; … the follow-ups go to M16") after an independent review with no blocking finding, except section 1 and the numbers of section 9, which amend frozen evidence of earlier milestones and the size tripwires, and section 11, whose public name is the maintainer's: those need his yes (the [M16 specification](../context/plan.md#m16--specification), "Maintainer-only decisions").
- **Decider:** the maintainer for the evidence amendments (section 1), the size numbers (section 9) and the Python JSON writer (section 11); the agent, under the delegation, for the rest.
- **Sources:**
  - Beads epic `lugos-ppx` and its children `lugos-u9c`, `lugos-41l`, `lugos-mlq`, `lugos-crz`, `lugos-j3n`, `lugos-nmg`, `lugos-0ur.32`, `lugos-ppx.1`; the pin-move tickets `lugos-2mx` and `lugos-602`; `lugos-cvn`;
  - decisions, 3 Dec ("M14 placement …": extension types; the journal entry's `usage`, charged again when recovery settles), 4 Dec ("M15 approved; … a small M16", "M15: the two reference defects"), 5 and 6 Dec ("M15 T21a2" and "M15 T20a2": shapes declared twice), 6 Dec ("M15 T23, Q2", "lugos-9r1", "Maintainer: M15 accepted": `lugos-cvn` for M16), 7 Dec ("M17 evidence amendments", "M17 accepted");
  - [ADR 0016](0016-request-hook-and-context-control.md) §9 (the `redact` limit on evaluation events), [ADR 0017](0017-governance-mechanisms.md) (Not covered, Follow-ups, Alternatives rejected), [ADR 0018](0018-multi-language-ports.md) §1 (the freeze and the fix-forward rule), §4 (the spec suite and the parity maps), [ADR 0019](0019-symmetric-language-layout.md) §6, [ADR 0009](0009-core-size-target.md) (core cap per milestone);
  - the frozen evidence tests `scripts/test/m12-evidence.test.ts` to `m15-evidence.test.ts`, `scripts/test/conformance/spec-suite.test.ts`, `scripts/test/conformance/runs.test.ts`, `scripts/test/layout.test.ts` and their fixtures, read at `3213bca1`;
  - the reference's `transition()` (`unsaved`, `settle`, `interrupt`) and run loop (`loop.ts`, where request ids are drawn), the AG-UI handler, `auditedAgent`, the hitl desk's `release`, the Elysia plugin, `evaluationEvent`, `VectorPort`, and the Rust core's `next_call`, `step_context` and `RunState`, read at `3213bca1`.

## Context

M16 is the small milestone the maintainer asked for after M15 (decisions, 4 Dec): the AG-UI claim release and an Elysia refusal callback (`lugos-u9c`), `redact` on evaluation events (`lugos-41l`), a document listing for vector stores (the rag half of `lugos-mlq`), two guide recipes (`lugos-crz`, `lugos-j3n`), and, held from M15, two defects of the reference core (`lugos-nmg`, `lugos-0ur.32`). Two items join it: the Rust step cost (`lugos-ppx.1`, found on 6 Dec, added by the agent beyond the "small M16" of 4 Dec; Rust only, on an unpublished crate) and, if the maintainer says so, a public Python JSON writer (`lugos-cvn`, which his row of 6 Dec placed "for M16").

Facts that constrain it (measured at `3213bca1`):

1. **Any change to the reference fails at least two gates.** FR-LANG0 (`m15-evidence.test.ts`) hashes every file under `packages/*/src` and `packages/*/test`, every `api/*.d.ts`, every `*.test.ts` that existed at the pin under `scripts/test/` and `examples/`, and the hash fixtures; it refuses a new file under `packages/`, requires the changed files to equal its `AMENDED` table exactly (line 115), and requires the exact package sizes at the pin (`PIN_SIZES`, line 128). `spec-suite.test.ts` requires the spec suite to list exactly the test files of the pin fixture with their hashes, and `generate.ts --check` requires it to equal what the tree gives. A change to `packages/core/src` or to the core line count also fails FR-GOV1 (`m14-evidence.test.ts`), which has no amendment table.
2. **The pin and its counts are literals in several places.** `PIN` in `scripts/conformance/fixtures.ts` writes `conformance/pin.json`, the spec suite's header and the header of 44 event and run fixtures. Literals tied to the pin: `m15-evidence.test.ts` lines 32 (fixture path), 58 to 72 (the M17 `AMENDED` table), 75 to 92 (`PIN_SIZES`), 106 (the commit), 108 (16 snapshots), 109 (4 hash fixtures), 128 (core 2,201); `spec-suite.test.ts` lines 21, 33 to 41, 89 to 106 (10 `.each` sites, 8 dynamic sites, 7 files with template titles) and 162; `conformance/runs.test.ts` line 223; `layout.test.ts` lines 151, 269 to 325 (FR-LAY3: the hashes of the four hash fixtures and of `pin.json`, line 310: the M17 rows of FR-LANG0's `AMENDED` table).
3. **A pin fixture covers the gate files that would change at a pin move.** A fixture captured at a commit *X* holds the hashes of `m15-evidence.test.ts`, `spec-suite.test.ts`, `layout.test.ts` and every other `*.test.ts` under `scripts/test/` and `examples/` as they are at *X*. If moving the pin to *X* needs a change to one of them, the gate fails against its own new fixture; and once the pin is at *X*, no gate test that exists at *X* can change, not even with the maintainer's approval, without another pin move. A commit cannot name its own hash, and the containers have no git.
4. **Each new reference test entry must be ported or justified in the same change.** `check-parity` refuses a `pending` gap once M15 is `done`, refuses a new in-scope test file without a row, and refuses a test of a `Ports:` module whose title the spec suite does not list.
5. **Editing an existing reference test file** fails FR-RES0, FR-CTX0 and FR-GOV0 unless the file gets an `AMENDED` row in each; a new test file passes them (they read only their fixtures' files).
6. **The two core defects.** (a) `settle()` appends an approval request to `state.requests` when its tool call settles, and the shell draws its `requestId` at that moment (`loop.ts`: an unknown outcome, a `needsApproval` answer, a returned ask), so two interrupts of one batch are listed, saved and emitted in settle order, and their ids follow that order too (`lugos-nmg`). A `beforeTool` interrupt draws its id at its consult. In a batch's tool phase the shell draws ids only for approval requests. (b) `unsaved()` ends a run whose save failed or was fenced out by emitting only the held `run.started`, so `usage` events the run already charged are lost while `RunState.usage` keeps them (`lugos-0ur.32`); `RunResult.usage`, a fold over the events, then under-reports tokens that were spent. The core's rule "Results derive from events" (`typescript/packages/core/AGENTS.md`) is broken in that case.
7. **No existing event or run fixture holds two approval requests in one batch** (the returned-ask fixture uses one ask and one value, decisions, 4 Dec). Whether any holds a failed save with held usage is checked first by T2 (assumption A1 of the specification).
8. **A resumed run can execute an approved tool before any event reaches the client.** On a resume, cleared tool calls run first; a non-proceed `afterTool` decision is emitted as a `decision` event before the `tool.result`, and `auditedAgent` sends its `hook.decision` entry before yielding that event. If the sink refuses it, the client sees `run.started` then `run.error` (`audit_failed`), the same two events as a resume refused before its first pull. A non-durable desk's `release` checks only the claim and the version, which nothing bumped, so releasing would let a second resume run the approved tool again; a durable desk's version moves at the begin save, so its `release` is then a no-op.
9. **The Rust core deep-copies the whole history at every step** to build the `ModelRequest` (`next_call`), because `ModelPort::stream` takes the request by value and `ModelRequest::messages` is a `Vec<Message>`; middleware adds one copy per hook and middleware (`step_context`, `prepare`), and `call_model` one more for the prepared request. The reference shares the array with the request. Measured (decisions, 6 Dec, "lugos-9r1"): 1.16 s of CPU time for 2,500 steps, 4.6 s for 5,000, 19 to 20 s for 10,000 (debug build), against 0.37 s for 10,000 steps in the reference.
10. **Rust traits are nominal.** `lugos-testing` depends only on `lugos-core` (`dependency-graph.json`), so its memory vector port cannot implement a trait declared in `lugos-rag`. M15 met the same constraint for managed stores by declaring the shapes twice, in `lugos-testing` and in `lugos-hitl`, with no dependency between them (decisions, 5 and 6 Dec).

## Decision

### 1. The pin window, a pin record per pin, and a pin move that edits no frozen file

M16 changes the reference in several tasks and moves the pin at its end (`lugos-2mx`). Three pieces of data replace the literals of fact 2:

- **The pin record** `scripts/test/fixtures/m15-pin-<pin>.json` holds, for the pin commit, the SHA-256 of every covered file (as today), and its `meta`: the package sizes and targets at the pin, the number of API snapshots and of hash fixtures, the core's line count, and the spec suite's counts (`.each` sites and dynamic sites per wave, the files with template titles). For `d93b935`, whose record already exists and never changes, T1 writes the `meta` in a sibling file `m15-pin-d93b935.meta.json` from today's literals. A record is written once, by `bun scripts/pin-record.ts capture <commit>` on the host (it reads `git cat-file blob <commit>:<path>` and runs the size report and the suite counter on the files of that commit), and never from the working tree.
- **The pin window** `conformance/unpinned.json` lists every covered file that differs from the pin record or is new under `packages/`, each with the task that changed it and the decisions row that allows it. Covered files are those of the record: reference sources, tests and snapshots, and the gate tests and hash fixtures that existed at the pin. So the window also carries the amendments of frozen gate tests, after a pin move as before it (the maintainer's yes is still needed for those, as today). At `3213bca1` it would list the thirteen files M17 amended; T1 moves them there from FR-LANG0's literal `AMENDED` table. A pin move empties it.
- **`conformance/pin.json`** names the pin; `PIN` in `scripts/conformance/fixtures.ts` stays the generator's single source, and a gate checks that both, the spec suite's header and every fixture header agree, and that the pin record of that commit exists.

The gates read these, once T1 has changed them:

- **FR-LANG0:** every covered file equals its hash in the pin record unless the window lists it; the set of differing or new files equals the window's list exactly (a listed file that does not differ fails too, as `AMENDED` does today); a new file outside `packages/` is not covered; sizes equal the record's `meta`, except a package that holds a listed file, which is measured against `SIZE_TARGETS`; the snapshot and fixture counts come from the record.
- **The spec-suite test** reads the pin, the record's hashes and the record's suite counts. While the window is open, the generator writes the suite as it is at the pin: a listed new test file is left out, and a listed changed test file keeps its committed entry, whose hash the test checks against the record; its titles are checked only at the pin move, when the file enters the suite with its new entry.
- **`conformance/runs.test.ts`** takes `PIN` instead of the literal.
- **FR-LAY3:** the three suite fixtures of M12 to M14 and `m15-pin-d93b935.json` keep their literal hashes (those files never change); `conformance/pin.json`, `PIN`, the suite header and the fixture headers name one commit, whose record exists; the M17 rows are asserted in the window while the pin is `d93b935`, and not after, since the pinned tree then holds the M17 edits.
- **FR-GOV1** gains an amendment table: a core source file may differ from `badfabc` only if listed with its SHA-256 after the change and the decision that allows it; the core line count becomes the exact count after M16; `api/core.d.ts` stays byte-identical. The core stays frozen at the recorded hashes; a later core change adds rows (through the window, since `m14-evidence.test.ts` is covered).
- **No gate can verify the pin record against git in a container.** The record's provenance is checked by `bun scripts/pin-record.ts verify` on the host, which recomputes each hash from `git cat-file` at the pin and compares; T12 runs it and records the output, and the independent judge reruns it. It is not part of `all`, because the containers have no git and a shallow clone lacks the pin. Consequence: after the pin move, the branch holding *X* is merged without squash or rebase, so that *X* stays reachable; `verify` fails if it is not.

**The pin move** is the commit right after the window's last commit *X*: `PIN` set to *X*, the generator run (with the window emptied, every reference test file enters the suite), the record of *X* captured, the parity maps filled, the window emptied. It changes no file the record of *X* covers, so FR-LANG0 holds at once against it; a gate test that M16 adds after *X* (`m16-evidence.test.ts`) is a new file. Corrections to the reference after the independent judgment reopen the window and repeat the move, which is data only.

**Language tests during a window.** The Python and Rust tests of a windowed change are written in `Ports: none` modules titled with their M16 criterion (fact 4). At the pin move the tests that reproduce a new reference entry get its title in a `Ports:` module; a test titled with a criterion that has no reference entry of its own (FR-FU5) stays `Ports: none`.

This amends ADR 0018 §1: its fix-forward clause ("moves the pin … in the same change") becomes "enters a pin window, then lands with the next pin move"; at least one pin move per reference milestone, data only.

### 2. A batch's interrupts are in tool-call order, with ids in draw order

When a batch interrupts, `transition()` sorts its approval requests by the index of their tool call in the reply and gives them the batch's request ids in the order they were drawn: the first request in call order receives the first id drawn, and so on. The interrupt state (`approvals`, `pendingToolCalls`) and the `interrupt` events then list the requests in call order, and since the shell draws ids only for approval requests during a tool phase (fact 6), the saved state and events are byte-identical whatever the order in which the tool calls settled. An id is opaque and no event or record carries it before the interrupt (assumption A3 of the specification, checked first by T2). A batch with one request is unchanged, as is a `beforeModel` interrupt. A resume answers by id and is unchanged. Drawing ids in call order in the shell instead was rejected: it would draw an id for every tool call and shift the ids of every run with tools.

### 3. A run that ends because a save failed still reports the usage it charged

When a save fails (`run_store_failed`) or is fenced out (`lease_lost`), the execution emits, before `run.error`, the held `run.started` (as today) and every held `usage` event, in the order they were held; no other held command runs (no tool result, model call, save or conversation append). The sum of an execution's `usage` events then equals its state's usage, and `RunResult.usage` counts the tokens that execution charged. Usage is per execution, as it already is: a fenced execution reports a journaled tool usage it charged, and the execution that recovers the run charges it again when it settles the journaled outcome (decisions, 3 Dec); summing across executions is the caller's. Documenting the gap instead was rejected: it breaks "results derive from events".

### 4. The AG-UI handler releases a claim only when no work can have happened

A resume served with `release` calls it once, after the run's terminal event, when both hold:

- the run emitted `run.error` after `run.started` with no event between them other than `usage` events (section 3: a failed first save of a recovering resume holds usage), whatever the error code; and
- no work of the resume can have run unreleasably: the resume is durable (`durable` given, so a tool that ran moved the claim's version at its begin save and `release` cannot reopen it), or none of its approvals approves a tool call (so no cleared tool call can have run before the first event).

Otherwise `release` is never called, as before: a non-durable resume that approved a tool call and is refused (fact 8) keeps its claim, and the caller releases it after checking, as the governance guide shows today. The handler reads only core events and the resume it was given, never a governance code, so `@lugos/ag-ui` keeps its single edge to the core. A release that rejects is ignored, as today. The option's documented contract ("never otherwise") is amended to this rule.

### 5. The Elysia plugin reports its own refusals through `approvals.onRefusal`

`LugosApprovals` gains an optional `onRefusal(refusal)`, called once for each resume the plugin refuses before the approval desk: a record of another agent's run (404), a refusal of the resume plan (400, 403, 404 or 409) and a refusal by `canAnswer` (403). The refusal carries the HTTP `status`, the `actor`, the `runId` when one run is known, and the `requestIds` of the answers. It is awaited before the response; if it throws or rejects, the plugin answers 500 and the desk is not called (fail-closed, as an audit sink). Not reported: refusals the desk writes (an audited desk audits them), the caller's own `Response`s from `actor` or `start`, and a `canAnswer` that throws (a 500, not a refusal). The plugin's option check validates `onRefusal` as a function when present, beside the required hooks. The name follows the event: the plugin does not depend on `@lugos/governance`, and a caller maps a refusal to an audit entry in its own code. ADR 0017's working name `onAudit` is not used, because the plugin audits nothing.

### 6. `evaluationEvent` takes the trace's `redact`

`evaluationEvent(record, { content: 'event', redact })` records `redact(explanation, 'assistant')` as the explanation: a judge's explanation is model output. `RedactWhere` gains no member, so the function type shared structurally with `@lugos/context` does not change. With `content: 'none'` (the default) `redact` is never called. Python: `evaluation_event(record, *, content=…, redact=None)`. Rust: `evaluation_event(record, options)` with `EvaluationEventOptions { content, redact: Option<Redact> }` (`Default`: content `None`, no redact), replacing the bare `EvaluationContent` parameter of the unpublished crate.

### 7. A listable vector port, outside the core port, declared on both sides

As M14 did for stores, the listing is an extension type, not a member of the published core port: `ListableVectorPort` in `@lugos/rag` is a `VectorPort` with `listDocuments({ limit, cursor? })`, which answers a page `{ items: { documentId, fingerprint }[], cursor? }`. `limit` is an integer from 1 to 1,000 (the M14 `ListQuery` bounds; another value is refused with `config_invalid` before any read); the cursor is opaque; every document present for the whole paging is listed exactly once; a document deleted between two pages is not listed and does not fail the paging; the order is stable for unchanged documents.

`@lugos/testing` declares the same shape structurally (`ListableVectorPortShape`, the M14 `*Shape` precedent), so it keeps its single edge to the core: `memoryVectorPort` implements it, in ascending order of document id by Unicode code point (the same order in the three languages, the cursor being the last id listed), and `listableVectorPortContract` runs against any implementation of the shape, as `vectorPortContract` does. In Python the two `Protocol`s are declared identically in `lugos.rag` and `lugos.testing`; in Rust the trait is declared in `lugos-rag` (`ListableVectorPort`) and again in `lugos-testing` (`ListableVectorPortShape`), with the same serde forms, as the managed store shapes are (fact 10); a store implements both, and `lugos-rag`'s tests run the contract through a thin adapter over the memory port. No dependency edge and no divergence row: the behaviour is the reference's, only the declaration is doubled.

### 8. The Rust core shares the history

A new public type `History` holds the messages of a run as a shared, copy-on-write list (`Arc<Vec<Message>>` inside): it dereferences to `[Message]`, converts from `Vec<Message>`, and serializes as a list with its own serde implementations, so no Cargo feature is enabled and no crate is added. `RunState::messages`, `ModelRequest::messages`, `PreparedRequest::messages` and `StepContext::messages` become `History`: building a request, a step context or a prepared request clones a pointer, and the run appends in place when it holds the only reference (a model or middleware that keeps its request or context makes the next append copy once, which is today's cost per step and no worse). `SerializedRunState` keeps `Vec<Message>`: a durable save writes the history at each checkpoint in every language, so that cost is inherent. This is a public API change of the unpublished Rust crate (`0.y`); the newtype leaves the representation free later. The TypeScript and Python cores copy only pointers per step and are not changed. The goal is the core's own cost per step; a provider still serializes the whole history at each model call.

### 9. Sizes

| Package | At `3213bca1` | Estimate | Target / tripwire |
|---|---|---|---|
| TypeScript core | 2,201 | +4 to +6 | 2,300 / cap **8**, tripwire **6** (maintainer) |
| ag-ui | 572 | +10 to +16 | 600 |
| elysia | 325 | +12 to +20 | 400 |
| otel | 643 | +2 to +4 | 650 (its 628 tripwire passed in M14; target kept by the maintainer; any overrun stops T6) |
| rag | 446 | +15 to +25 | 900 |
| testing | 2,214 | +40 to +60 | 2,300 / tripwire 2,215 → **2,290** (maintainer) |
| Python core, otel, rag, testing | 3,206, 807, 549, 2,589 | +3 to +6, +3 to +6, +12 to +20, +40 to +60 | unchanged targets and tripwires (rag 580 is the tightest) |
| Rust core | 3,718 | +40 to +55 (`History`, its serde, the two fixes) | 3,950 / tripwire 3,750 → **3,800** (maintainer) |
| Rust otel, rag, testing | 938, 879, 3,345 | +8 to +15, +15 to +25, +50 to +80 | unchanged targets and tripwires |

No size target changes, so `scripts/test/size.test.ts` (frozen) is untouched; tripwires are recorded here and in the decisions log, as before. Passing a tripwire stops the task for a decision (ADR 0009). Section 11 lowers the Python sizes if it is done.

### 10. Two follow-ups become guide recipes

Per-value key derivation (`lugos-crz`) stays a rejected alternative of ADR 0017: the governance guide gains a recipe that retires a key before it seals 2^32 values, by adding a new current key to the caller's key ring. Search over conversations (`lugos-j3n`) stays the caller's projection: the rag guide gains a recipe that indexes conversation exchanges, read through the caller's conversation store, into the caller's own vector port with `@lugos/rag`. Both tickets close with their recipe.

### 11. A public JSON text writer in Python's core, if the maintainer says so

`lugos.core.json_text(value) -> str` writes a JSON value as the reference's `JSON.stringify` does, as `lugos_core::json_text` does in Rust (decisions, 6 Dec), and replaces the seven private copies of the ECMAScript number writer in `core`, `tools`, `provider-http`, `otel`, `evals`, `rag` and `testing`'s canonical form, each package keeping its own key order where the reference's differs (D-9, D-12). It is a new public name, so it needs the maintainer's yes (Q5 of the specification); without it, `lugos-cvn` stays a follow-up.

## Alternatives rejected

- **A pin move with each reference task** (ADR 0018 §1 read literally). Each move regenerates every fixture header and captures a record, and fact 3 needs the data-driven gates anyway; several moves in one milestone multiply regenerated bytes for no evidence.
- **All reference changes in one commit with the pin move.** It leaves no test-first commit per change and makes the milestone's largest change unreviewable.
- **Checking the pin record against git inside `all`.** The containers have no git, a shallow clone lacks the pin, and a test cannot name its own commit; a host command run at the move and by the judge gives the same proof.
- **Allowing `pending` parity gaps during M16.** It changes `check-parity`'s reading of the milestone status for one milestone; porting each new entry before the pin move costs the same and keeps the gate as it is.
- **Comparing interrupt lists "up to one renaming of ids"** for `lugos-nmg`. It needs a new fixture order mode in three runners and leaves a host-dependent id assignment in a state other languages resume.
- **Sorting interrupts in the runtime shell** (`loop.ts`). The order of events is a decision of `transition()` (core rules); the shell only executes.
- **Releasing on any `run.error` right after `run.started`**, or only on `audit_failed`. Both release a non-durable claim after an approved tool ran (fact 8); the second also makes the handler name a governance code.
- **A `RedactWhere` member `'evaluation.explanation'`.** It widens a type `@lugos/context` shares structurally, for a value that is model output like any assistant text.
- **`listDocuments` on the core `VectorPort`**, or a `testing → rag` edge. The first makes every existing vector adapter incomplete; the second gives `testing` a second runtime edge where M14 and M15 chose declared shapes.
- **A counting allocator to measure the Rust step cost.** It needs `unsafe` code in a test target, which `rs-check` forbids on every target.
- **`Vec<Arc<Message>>`, a bare `Arc<Vec<Message>>` field, or a persistent vector in Rust.** The first still copies one pointer per message per step; the second fixes the representation in the API; the third is a new dependency.

## Consequences

- FR-LANG0, the spec-suite test, the runs test and FR-LAY3 follow `conformance/pin.json`, the pin record and the window; a later pin move is data only, plus the record capture and its host verification; an amendment of a gate test after a move goes through the window with its decision.
- FR-GOV1 records the core hashes after M16; the next change to the core adds rows, with the maintainer.
- The cross-language suite gains an event fixture with two approval requests in one batch, exact under every completion order, and one with a save that fails while usage is held; both languages reproduce them.
- The glossary gains *Pin window*, *Pin record*, *Resume refusal* and *Document listing*.
- Public API: `approvals.onRefusal` (elysia), the amended `release` rule (ag-ui), the `redact` option of `evaluationEvent` (otel, three languages), `ListableVectorPort` (rag) and `ListableVectorPortShape` with `listableVectorPortContract` (testing), in three languages; in Rust, `History` and the options of `evaluation_event`; in Python, `json_text` if Q5 is yes. Each TypeScript change ships with a minor changeset.

## Follow-ups

- The other deferred follow-ups of decisions, 4 Dec, stay deferred.

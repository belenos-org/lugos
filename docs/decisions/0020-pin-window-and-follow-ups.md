# ADR 0020 — The pin window, and the follow-ups of M13 to M15 (M16)

- **Status:** Proposed (2026-12-07). The agent may approve it under the delegation (M16 is in its range: decisions, 4 Dec, "M15 approved; … the follow-ups go to M16") after an independent review with no blocking finding, except section 1 and the numbers of section 9, which amend frozen evidence of earlier milestones and the size tripwires: those need the maintainer's yes (the [M16 specification](../context/plan.md#m16--specification), "Maintainer-only decisions").
- **Decider:** the maintainer for the evidence amendments (section 1) and the size numbers (section 9); the agent, under the delegation, for the rest.
- **Sources:**
  - Beads epic `lugos-ppx` and its children `lugos-u9c`, `lugos-41l`, `lugos-mlq`, `lugos-crz`, `lugos-j3n`, `lugos-nmg`, `lugos-0ur.32`, `lugos-ppx.1`; the pin-move tickets `lugos-2mx` and `lugos-602`;
  - decisions, 4 Dec ("M15 approved; … a small M16", "M15: the two reference defects"), 6 Dec ("M15 T23, Q2", "lugos-9r1"), 7 Dec ("M17 evidence amendments", "M17 accepted");
  - [ADR 0016](0016-request-hook-and-context-control.md) §9 (the `redact` limit on evaluation events), [ADR 0017](0017-governance-mechanisms.md) (Not covered, Follow-ups, Alternatives rejected), [ADR 0018](0018-multi-language-ports.md) §1 (the freeze and the fix-forward rule), §4 (the spec suite and the parity maps), [ADR 0019](0019-symmetric-language-layout.md) §6, [ADR 0009](0009-core-size-target.md) (core cap per milestone);
  - the frozen evidence tests `scripts/test/m12-evidence.test.ts` to `m15-evidence.test.ts`, `scripts/test/conformance/spec-suite.test.ts`, `scripts/test/layout.test.ts` and their fixtures, read at `3213bca1`;
  - the reference's `transition()` (`unsaved`, `settle`, `interrupt`), the AG-UI handler, the Elysia plugin, `evaluationEvent`, `VectorPort` and the Rust core's `next_call`, read at `3213bca1`.

## Context

M16 is the small milestone the maintainer asked for after M15 (decisions, 4 Dec): the AG-UI claim release and an Elysia refusal callback (`lugos-u9c`), `redact` on evaluation events (`lugos-41l`), a document listing for vector stores (the rag half of `lugos-mlq`), two guide recipes (`lugos-crz`, `lugos-j3n`), and, held from M15, two defects of the reference core (`lugos-nmg`, `lugos-0ur.32`) and a Rust performance defect (`lugos-ppx.1`).

Facts that constrain it (measured at `3213bca1`):

1. **Any change to the reference fails at least two gates.** FR-LANG0 (`m15-evidence.test.ts`) hashes every file under `packages/*/src` and `packages/*/test`, every `api/*.d.ts`, every `*.test.ts` that existed at the pin under `scripts/test/` and `examples/`, and every hash fixture, and requires the exact package sizes at the pin (`PIN_SIZES`); a new file under `packages/` fails it too. `spec-suite.test.ts` requires `conformance/spec-suite.json` to list exactly the test files of FR-LANG0's fixture with their hashes, and `generate.ts --check` requires the snapshot to equal what the tree gives. A change to `packages/core/src` or a different core line count also fails FR-GOV1 (`m14-evidence.test.ts`), which has no amendment table.
2. **The pin is named in several places.** `PIN` in `scripts/conformance/fixtures.ts` writes `conformance/pin.json`, the spec suite's header and the header of the 44 event and run fixtures; `m15-evidence.test.ts`, `spec-suite.test.ts` and `layout.test.ts` (FR-LAY3, which hash-freezes `pin.json` and the four hash fixtures) name `d93b935` literally.
3. **The FR-LANG0 fixture covers the gate files that a pin move would edit.** A fixture captured at a commit *X* holds the hashes of `m15-evidence.test.ts`, `spec-suite.test.ts` and `layout.test.ts` as they are at *X*. If moving the pin to *X* needs a change to one of them, the gate fails at once against its own new fixture; and a commit cannot name its own hash in `pin.json`.
4. **Each new reference test entry must be ported or justified in the same change.** `check-parity` refuses a `pending` gap once M15 is `done`; a new in-scope test file without a row fails ("missing row").
5. **Editing an existing reference test file** also fails FR-RES0, FR-CTX0 and FR-GOV0 unless the file gets an `AMENDED` row in each; a new test file passes them (they read only their fixtures' files).
6. **The two core defects.** (a) `settle()` appends an approval request to `state.requests` when the tool call settles, so two interrupts of one batch are listed, saved and emitted in settle order, which depends on the host's scheduling (`lugos-nmg`). (b) `unsaved()` ends a run whose save failed or was fenced out by emitting only the held `run.started` and dropping every other held command, so `usage` events the run already charged are lost while `RunState.usage` keeps them (`lugos-0ur.32`); `RunResult.usage`, a fold over the events, then under-reports tokens that were spent. The core's rule "Results derive from events" (`typescript/packages/core/AGENTS.md`) is broken in that case.
7. **No existing event or run fixture holds two interrupts in one batch** (the returned-ask fixture uses one ask and one value, decisions, 4 Dec). Whether any holds a failed save with held usage is checked first by T2 (assumption A1 of the specification).
8. **The Rust run deep-copies the whole history once per step** to build the `ModelRequest` (`next_call`, `rust/core/src/domain/transition.rs`), because `ModelPort::stream` takes the request by value and `ModelRequest::messages` is a `Vec<Message>`; middleware adds one more copy per hook and middleware (`step_context`, `prepare`). The reference shares the array with the request. Measured (decisions, 6 Dec, "lugos-9r1"): 1.16 s of CPU time for 2,500 steps, 4.6 s for 5,000, 19 to 20 s for 10,000 (debug build), against 0.37 s for 10,000 steps in the reference.

## Decision

### 1. The pin window: reference changes between two pin moves, and a pin move that edits no frozen file

M16 changes the reference in several tasks and moves the pin **once**, at its end (`lugos-2mx`). Between the first reference change and the pin move, the reference is ahead of the pin by a declared set of files, the **pin window**:

- `conformance/unpinned.json` lists, by identity (ADR 0019 §2), every file under `packages/*/src`, `packages/*/test` and every `api/*.d.ts` that differs from the pin or did not exist there, each with the task that changed it, and names the milestone that opened the window. It is empty (no file listed) outside a window.
- **FR-LANG0** allows a listed file to differ or to be new, and nothing else; a package that holds a listed file is measured against its size target (`SIZE_TARGETS`) instead of its size at the pin. An existing reference test file may be listed only with an `AMENDED` row of FR-RES0, FR-CTX0 and FR-GOV0 where their suites hold it.
- **The generator** writes the spec suite as it is at the pin while the window is open: a listed new test file is left out, and a listed changed test file keeps its entry at the pin. Event and run fixtures are still generated by the current reference, so a reference change that would change an existing fixture cannot enter the window: it lands with the pin move (fact 7, assumption A1).
- **The pin moves without editing a frozen file.** `m15-evidence.test.ts`, `spec-suite.test.ts` and FR-LAY3 are changed once, while the window opens, to read the pin from `conformance/pin.json` and the fixture `scripts/test/fixtures/m15-pin-<pin>.json`, which also records the package sizes at the pin (replacing the literal `PIN_SIZES`). The pin move is then the commit right after the window's last commit *X*: `PIN` set to *X*, the generator run, the fixture of *X* captured from git (`git cat-file blob X:<path>`, on the host) with its sizes, the parity maps updated, the window emptied. It changes no file that the fixture of *X* covers, so FR-LANG0 holds at once against it; for the same reason a gate test that must change after *X* is a new file created after *X*. The fixture `m15-pin-d93b935.json` stays as it is (it is covered by the fixture of *X*).
- **Language tests during a window.** `check-parity` refuses a test of a `Ports:` module whose title the spec suite does not list, and the suite stays the pin's while the window is open. So the Python and Rust tests of a windowed change are written in `Ports: none` modules, titled with their M16 criterion; the pin move gives them the `Ports:` line and the reference titles of the new entries, and fills the parity rows.
- **FR-GOV1** gains an amendment table: a core source file may differ from `badfabc` only if listed with its SHA-256 after the change and the decision that allows it, and the core line count becomes the exact count after M16. `api/core.d.ts` stays byte-identical. The core stays frozen after M16, at the recorded hashes.

This amends ADR 0018 §1: its fix-forward clause ("moves the pin … in the same change") becomes "enters a pin window, then lands with the next pin move"; one pin move per reference milestone remains the rule.

### 2. The order of a batch's interrupts is the order of its tool calls

When a batch interrupts, its approval requests are listed in the interrupt state (`approvals`, `pendingToolCalls`) and emitted as `interrupt` events in the order of their tool calls in the reply, whatever the order in which the tool calls settled. The sort happens once, in `transition()`, when the run interrupts. A `beforeModel` interrupt has a single request and is unchanged. A resume answers requests by id, so no resume changes.

### 3. A run that ends because a save failed still reports the usage it charged

When a save fails (`run_store_failed`) or is fenced out (`lease_lost`), the run emits, before `run.error`, the held `run.started` (as today) and every held `usage` event, in the order they were held; no other held command runs (no tool result, no model call, no conversation append, no save). The sum of the run's `usage` events then equals `RunState.usage`, as in every other run, and `RunResult.usage` counts the tokens spent. Documenting the gap instead was rejected: it breaks the core's "results derive from events" rule.

### 4. The AG-UI handler releases a claim when a resume ends before doing anything

A resume served with `release` calls it once, after the run's terminal event, when the run emitted `run.error` directly after `run.started` with no event between them, whatever the error code. This covers a resume refused by an audit sink before its first pull (`audit_failed`, ADR 0017), and also a first save that failed: in both the run did no work and the claim would otherwise stay held. The handler reads only core events and never names a governance code, so `@lugos/ag-ui` keeps its single edge to the core. A release that rejects is ignored, as today; the response is not changed. Once any other event has followed `run.started`, `release` is never called, as before. The option's documented contract ("never otherwise") is amended to this rule.

### 5. The Elysia plugin reports its own refusals through `approvals.onRefusal`

`LugosApprovals` gains an optional `onRefusal(refusal)`, called once for each resume the plugin refuses before the approval desk: a record of another agent's run (404), a refusal of the resume plan (400, 403, 404 or 409) and a refusal by `canAnswer` (403). The refusal carries the HTTP `status`, the `actor`, the `runId` when one run is known, and the `requestIds` of the answers. It is awaited before the response; if it throws, the plugin answers 500 and the desk is not called (fail-closed, as an audit sink). Refusals written by the desk itself (already audited by an audited desk) and the caller's own `Response`s are not reported. The name follows the event, not a governance concept: the plugin does not depend on `@lugos/governance`, and a caller maps a refusal to an audit entry in its own code. ADR 0017's working name `onAudit` is not used, because the plugin audits nothing.

### 6. `evaluationEvent` takes the trace's `redact`

`evaluationEvent(record, { content: 'event', redact })` records `redact(explanation, 'assistant')` as the explanation: a judge's explanation is model output. `RedactWhere` gains no member, so the function type shared structurally with `@lugos/context` does not change. With `content: 'none'` (the default) `redact` is never called. Python and Rust gain the same option.

### 7. A listable vector port, outside the core port

As M14 did for stores, the listing is an extension type, not a member of the published core port: `ListableVectorPort` in `@lugos/rag` is a `VectorPort` with `listDocuments({ limit, cursor? })`, which answers a page `{ items: { documentId, fingerprint }[], cursor? }`. `limit` is an integer from 1 to 1,000 (the M14 `ListQuery` bounds); the cursor is opaque; every document present for the whole paging is listed exactly once; a document deleted between two pages is not listed and does not fail the paging; the order is stable for unchanged documents. `memoryVectorPort` of `@lugos/testing` implements it, in ascending order of document id by Unicode code point (the same order in the three languages), and a contract `listableVectorPortContract` runs against any implementation, as `vectorPortContract` does. Python and Rust gain the same type, memory implementation and contract.

### 8. The Rust core shares the history with each model request

`ModelRequest::messages`, `PreparedRequest::messages` and `StepContext::messages` become a shared, copy-on-write history (`Arc<Vec<Message>>`): building a request, a step context or a prepared request clones a pointer, and the run appends in place when it holds the only reference (a model that keeps its request makes the next append copy once, which is today's cost). The serialized form does not change: a small `serde` adapter writes and reads the history as a list, so no Cargo feature is enabled and no crate is added. `SerializedRunState` keeps `Vec<Message>`: a durable save writes the history at each checkpoint in every language, so that cost is inherent. This is a public API change of the unpublished Rust crate (`0.y`). The TypeScript and Python cores copy only pointers per step and are not changed.

### 9. Sizes

| Package | At `3213bca1` | Estimate | Target / tripwire |
|---|---|---|---|
| TypeScript core | 2,201 | +3 to +5 | 2,300 / cap **8**, tripwire **6** (maintainer) |
| ag-ui | 572 | +8 to +14 | 600 |
| elysia | 325 | +12 to +20 | 400 |
| otel | 643 | +2 to +4 | 650 (its 628 tripwire passed in M14; target kept by the maintainer) |
| rag | 446 | +15 to +25 | 900 |
| testing | 2,214 | +40 to +60 | 2,300 / tripwire 2,215 → **2,290** (maintainer) |
| Python core, otel, rag, testing | 3,206, 807, 549, 2,589 | +2 to +4, +3 to +6, +12 to +20, +40 to +60 | unchanged targets and tripwires |
| Rust core | 3,718 | +40 to +55 (the shared history and its adapter, the two fixes) | 3,950 / tripwire 3,750 → **3,800** (maintainer) |
| Rust otel, rag, testing | 938, 879, 3,345 | +5 to +10, +15 to +25, +50 to +80 | unchanged targets and tripwires |

No size target changes, so `scripts/test/size.test.ts` (frozen) is untouched; tripwires are recorded here and in the decisions log, as before. Passing a tripwire stops the task for a decision (ADR 0009).

### 10. Two follow-ups become guide recipes

Per-value key derivation (`lugos-crz`) stays a rejected alternative of ADR 0017: the governance guide gains a recipe that retires a key before it seals 2^32 values, by adding a new current key to the caller's key ring. Search over conversations (`lugos-j3n`) stays the caller's projection: the rag guide gains a recipe that indexes conversation exchanges, read through the caller's conversation store, into the caller's own vector port with `@lugos/rag`. Both tickets close with their recipe.

## Alternatives rejected

- **A pin move with each reference task** (ADR 0018 §1 read literally). Each move regenerates every fixture header, captures a fixture from git and needs the gate files to change, which fact 3 makes impossible in the same commit without the data-driven gates of section 1 anyway; five moves in one milestone multiply the regenerated bytes for no evidence.
- **All reference changes in one commit with the pin move.** It leaves no test-first commit per change and makes the milestone's largest change unreviewable.
- **Allowing `pending` parity gaps during M16.** It changes `check-parity`'s reading of the milestone status for one milestone; porting each new entry before the pin move costs the same and keeps the gate as it is.
- **Sorting interrupts in the runtime shell** (`loop.ts`). The order of events is a decision of `transition()` (core rules); the shell only executes.
- **Keeping one interrupt per batch in fixtures and documenting the order** (`lugos-nmg`, option b). It leaves a host-dependent order in a saved state that other languages resume.
- **Releasing only on `audit_failed`.** It makes the AG-UI handler name a governance code, an edge the dependency graph does not have.
- **A `RedactWhere` member `'evaluation.explanation'`.** It widens a type `@lugos/context` shares structurally, for a value that is model output like any assistant text.
- **`listDocuments` on the core `VectorPort`.** It makes every existing vector adapter incomplete, and M14 decided extension types for new store methods.
- **A counting allocator to measure the Rust step cost.** It needs `unsafe` code in a test target, which `rs-check` forbids on every target.
- **`Vec<Arc<Message>>` or a persistent vector in Rust.** The first still copies one pointer per message per step and changes the API all the same; the second is a new dependency.

## Consequences

- The FR-LANG0, FR-LAY3 and spec-suite gates follow `conformance/pin.json`; a later pin move is data only, plus the fixture capture.
- FR-GOV1 records the core hashes after M16; the next change to the core amends that table again, with the maintainer.
- The cross-language suite gains an event fixture with two interrupts in one batch, exact under every completion order, and one with a save that fails while usage is held; both languages reproduce them.
- The glossary gains *Pin window*, *Resume refusal* and *Document listing*.
- Public API: `approvals.onRefusal` (elysia), the amended `release` rule (ag-ui), the `redact` option of `evaluationEvent` (otel, three languages), `ListableVectorPort` (rag, three languages) and `listableVectorPortContract` (testing, three languages); in Rust, the shared history type. Each TypeScript change ships with a minor changeset.

## Follow-ups

- A public JSON text writer in Python's core (`lugos-cvn`) is not part of M16.
- The other deferred follow-ups of decisions, 4 Dec, stay deferred.

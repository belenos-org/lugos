# Usage registry: `@lugos/elysia`

M10, task T3 (D-1). The usage tests of `@lugos/elysia` in [`packages/elysia/test/usage/`](../../../typescript/packages/elysia/test/usage/), what each one documents, and what became of every test that existed before them. The fault reports are [`elysia.baseline.json`](elysia.baseline.json) (T2, on the suite before any change) and [`elysia.writer.json`](elysia.writer.json) (this task, on the final suite), both from the catalogue [`scripts/faults/elysia.json`](../../../scripts/faults/elysia.json).

## User tasks, exports and usage tests

The entry point `@lugos/elysia` exports `lugos`, `LugosOptions` and `LugosApprovals`. `check-usage` reports 3/3 used, 0 excluded, 0 missing, so [`exclusions.json`](../../../typescript/packages/elysia/test/usage/exclusions.json) is empty.

| User task | Exports used | Guide or README section | Usage test |
|---|---|---|---|
| Mount agents and run them over AG-UI; custom frames with `activities`; refusals before a run; configuration errors at start-up (FR-EL7); several agents, each resumed only on its own route | `lugos`, `LugosOptions` | Guide, [A complete program](../../guides/elysia.md#a-complete-program); README, Options | `serve-an-agent-over-http.test.ts` |
| Approve, edit or deny a tool call; cancel; a request past its time to live; answer the requests of a run one at a time | `lugos` | Guide, [A complete program](../../guides/elysia.md#a-complete-program); README, Resume entries | `approve-edit-or-deny-a-tool-call.test.ts` |
| Decide who may answer: `actor`, `canAnswer`, `assign`, the order of the checks, refusals that write nothing | `lugos`, `LugosApprovals` | Guide, [Failure cases](../../guides/elysia.md#failure-cases); README, Security notes | `decide-who-may-answer.test.ts` |
| Ask the user through a form (`askTool()`, MCP `ElicitResult`) | `lugos` | README, Resume entries (no guide section runs it over HTTP) | `ask-the-user-through-a-form.test.ts` |
| Show a reviewer their queue, `GET <prefix>/approvals` | `lugos`, `LugosApprovals` | Guide, [A complete program](../../guides/elysia.md#a-complete-program) (step 2) | `list-the-approval-queue.test.ts` |
| Keep conversations on the server, keyed by user and thread | `lugos` | README, Security notes (no guide section runs it over HTTP) | `keep-conversations-on-the-server.test.ts` |
| Serve durable runs and recover one whose process died | `lugos` | README, [Durable runs](../../../typescript/packages/elysia/README.md#durable-runs) | `recover-a-durable-run.test.ts` |
| Give the plugin a desk of your own and know what each desk refusal becomes | `lugos` | README, Routes and status codes | `wrap-the-approval-desk.test.ts` |
| Serve agents without Elysia (added 12 Dec, `lugos-e8m`; entry point `@lugos/elysia/router`) | `aguiRouter`, `LugosOptions`, `LugosApprovals` | README, [Without Elysia](../../../typescript/packages/elysia/README.md#without-elysia) | `serve-agents-without-elysia.test.ts` |

## Pre-existing tests and their decisions

Before this task the package had 66 tests in 9 files (bun counts each `it.each` row): 15 acceptance tests, 51 unit tests. The usage files found uncommitted in the worktree (5 files, 12 tests, from an interrupted writer) were reviewed and kept, with their type assertions (`as T`) removed, a type error fixed, and the checks added below.

| File, test | Decision | Reason | Faults it caught in the baseline | Where they are caught now |
|---|---|---|---|---|
| `acceptance/plugin.test.ts`, FR-EL1 | kept | Criterion carrier; holds the suite-wide `denyNetwork` assertion (G-2) | none alone | — |
| `acceptance/plugin.test.ts`, FR-EL2 | kept | Criterion carrier; abort and detach behaviour through the official client, which a usage test cannot import from the archives | resume-context-dropped, resume-model-dropped | itself and others |
| `acceptance/plugin.test.ts`, FR-EL3 | kept | Criterion carrier; the official client's `buildResumeArray` | approved-edited-input-dropped, expires-at-milliseconds-two-digits, interrupt-expires-at-is-created-at, resume-context-dropped, resume-model-dropped | itself, and the usage tests in the table below |
| `acceptance/plugin.test.ts`, FR-EL4 | kept | Criterion carrier | approved-edited-input-dropped, requests-of-two-runs-accepted, unknown-request-404-before-actor, can-answer-truthy-consents, can-answer-does-not-see-edited-input, start-response-on-resume-becomes-500, resume-context-dropped, resume-model-dropped | itself, and `decide-who-may-answer` |
| `acceptance/plugin.test.ts`, FR-EL5 | kept | Criterion carrier; its many-scenario resume walk through the official client | approval-cancelled-reason-misspelt, requests-of-two-runs-accepted, expired-record-reads-as-contradicted, expires-at-milliseconds-two-digits, resume-on-other-agent-route-accepted, resume-context-dropped, resume-model-dropped, claimed-run-gives-404 | itself; resume-on-other-agent-route-accepted also by `serve-an-agent-over-http` (two agents, T4 C4) |
| `acceptance/plugin.test.ts`, FR-EL6 | merged | Its scenario (queue order, other assignee, expired request, 401, generic 500) is the usage test `list-the-approval-queue.test.ts`, which now carries the ID FR-EL6 | queue-actor-response-replaced-by-403, queue-error-leaks-message | `list-the-approval-queue` |
| `acceptance/plugin.test.ts`, FR-EL7 | merged (T4, C5) | Its checks (missing hooks, shared agent name, unknown agent, a plugin without approvals) are the usage test `serve-an-agent-over-http`, FR-EL7, which now carries the ID; the unknown agent is posted raw (404, no event stream) instead of through the official client, which a usage test cannot import from the archives | missing-assign-hook-accepted, duplicate-agent-names-accepted, unknown-agent-gives-400 | `serve-an-agent-over-http` |
| `acceptance/ask.test.ts`, FR-ASK6, FR-ASK7, FR-ASK9 | kept | Criterion carriers; the official client's elicitation path | elicitation-cancelled-reads-as-decline, elicitation-decline-rejected, elicitation-answered-by-non-asker, pending-interrupt-loses-elicitation, elicitation-not-bound-to-asker, resume-model-dropped | themselves and `ask-the-user-through-a-form` (pending-interrupt-loses-elicitation: FR-ASK6 and FR-MI5) |
| `acceptance/carry.test.ts`, FR-MI5 | kept | Criterion carrier (a carry never leaves the server) | pending-interrupt-loses-elicitation, expires-at-milliseconds-two-digits, interrupt-expires-at-is-created-at, resume-model-dropped | itself |
| `acceptance/conversations.test.ts`, FR-CV6 | kept | Criterion carrier | conversations-not-passed, resume-context-dropped | itself and `keep-conversations-on-the-server` |
| `acceptance/durable.test.ts`, FR-DU5, FR-DU8 | kept | Criterion carriers; FR-DU8 is the only test of interrupts saved but never recorded (it needs a run store that stops after a chosen write) | approved-edited-input-dropped, resume-durable-port-dropped, unrecorded-interrupts-give-409, claimed-run-gives-404, resume-context-dropped, resume-model-dropped | themselves and `recover-a-durable-run` (unrecorded-interrupts-give-409 only in FR-DU8) |
| `acceptance/release.test.ts`, FR-RV4 | kept | Criterion carrier, regression of a fixed defect (a claim never released) | claimed-run-never-released, claimed-run-gives-404 | itself (claimed-run-never-released only here) |
| `unit/entry-point.test.ts`, "exports lugos only" | deleted | The `api/elysia.d.ts` snapshot and `check-usage` cover the entry point's exports | none | — |
| `unit/plugin.test.ts`, "gives 409 when another writer answers differently between the checks and the writes" | rewritten | `wrap-the-approval-desk`, second test: a desk where another reviewer answers first | none | — |
| `unit/plugin.test.ts`, "gives 404 when the record is gone…" | rewritten | `wrap-the-approval-desk`, second test (`missing`) | desk-refusals-other-than-conflict-ignored | `wrap-the-approval-desk` |
| `unit/plugin.test.ts`, "gives the status of a desk that refuses an answer as invalid / forbidden…" (2) | rewritten | `wrap-the-approval-desk` (a publishing freeze gives `forbidden`; `invalid`) | desk-refusals-other-than-conflict-ignored | `wrap-the-approval-desk` |
| `unit/plugin.test.ts`, "goes on when the desk reads an answered request as expired" | merged | The real desk returns `expired` in `approve-edit-or-deny-a-tool-call` (a request past its time to live), which shows the same path | resume-model-dropped | many |
| `unit/plugin.test.ts`, "passes activities to the handler and serves its routes under the prefix" | rewritten | `serve-an-agent-over-http`, first test (`activities` under `/ai`), and `list-the-approval-queue`, FR-EL6, which reads the queue at `/ai/approvals` (added in T4, C2: until then no test read the queue under a prefix) | activities-not-passed; also the challenger's ch-queue-ignores-prefix | `serve-an-agent-over-http`; `list-the-approval-queue` |
| `unit/plugin.test.ts`, "lists a pending unknown-outcome request again…" | rewritten | `recover-a-durable-run` (a resend lists the unknown-outcome request again, with its key) | resume-durable-port-dropped | FR-DU5, FR-DU8, `recover-a-durable-run` |
| `unit/resume.test.ts`, `answerOf` (14 rows) | deleted | Internal. Every answer form is shown through a resume: valid forms in `approve-edit-or-deny-a-tool-call`, malformed approvals (another key, a non-text reason, an `ElicitResult` or bare object on a tool approval) in `decide-who-may-answer`, added in T4 (C1) after the challenger showed two of these rules unguarded | approval-cancelled-reason-misspelt, approved-edited-input-dropped, denied-reason-dropped; also the challenger's ch-approved-extra-keys-accepted, ch-denied-reason-not-string-accepted | `approve-edit-or-deny-a-tool-call`, `decide-who-may-answer` |
| `unit/resume.test.ts`, `planResume` (10 rows) | deleted | Internal; each refusal is shown through a resume. The 409 for an answer resent by another reviewer was unguarded after T3 (challenger, C1); `approve-edit-or-deny-a-tool-call` now has the chief editor resend the editor's answer and get 409 before `canAnswer` is asked | requests-of-two-runs-accepted, repeated-request-accepted, outcome-unknown-edited-input-accepted, approved-edited-input-dropped, denied-reason-dropped, expired-record-reads-as-contradicted, resend-with-edited-input-contradicts; also the challenger's ch-resend-by-other-actor-accepted | `decide-who-may-answer` (repeated, two runs, unknown beside known), `recover-a-durable-run` (input on an unknown-outcome request, 400 before `canAnswer`), `approve-edit-or-deny-a-tool-call` (expired; an edited answer sent again with the next one) |
| `unit/resume.test.ts`, elicitation answers (15 rows) | deleted | Internal; shown by `ask-the-user-through-a-form` (since T4, C1, also a decline with content, a bare content object and an `{ answer }` payload, each 400 before `canAnswer`) and FR-ASK6/7/9 | elicitation-cancelled-reads-as-decline, elicitation-accept-skips-one-form-issue, elicitation-decline-rejected, elicitation-answered-by-non-asker | `ask-the-user-through-a-form` (content that breaks the form gets 400 before `canAnswer` is asked), FR-ASK7, FR-ASK9 |
| `unit/resume.test.ts`, `requestOf` "rebuilds a tool request…" | kept (internal) | Guards an invariant no public seam shows: see the survivors section | pending-interrupt-loses-tool-input | itself |
| `unit/resume.test.ts`, `requestOf` elicitation and unknown-outcome (2) | deleted | Their other fault is caught by FR-ASK6 and FR-MI5; the unknown-outcome request listed again is shown by `recover-a-durable-run` | pending-interrupt-loses-tool-input, pending-interrupt-loses-elicitation | the kept `requestOf` test; FR-ASK6, FR-MI5 |
| `unit/resume.test.ts`, `isoTime` | kept (internal) | Hand-written calendar arithmetic checked against `toISOString` on edge and seeded dates from year 0 to 9999; a usage test sees one date per run | expires-at-milliseconds-two-digits | itself and others |

The support files `test/support/client.ts`, `runs.ts` and `durable.ts` stay: the kept acceptance tests use them. Since main's commit 44883bc, Vitest resolves `@lugos/*` to `src/`, so the usage tests count toward the Node coverage of `src/`. No kept source-importing test is a mere coverage carrier: the acceptance tests carry criterion IDs (FR-RV4 is also a regression test), `requestOf` is the only guard of `pending-interrupt-loses-tool-input`, and `isoTime` the only check of the date arithmetic over years 0 to 9999.

Criterion IDs moved: FR-EL6, from `acceptance/plugin.test.ts` to `usage/list-the-approval-queue.test.ts` (T3); FR-EL7, from `acceptance/plugin.test.ts` to `usage/serve-an-agent-over-http.test.ts` (T4). Every other ID stays where it was; `check-criteria` is green.

## Counts

| | Files | Tests |
|---|---|---|
| Before | 9 (6 acceptance, 3 unit) | 66 (15 acceptance, 51 unit) |
| After T3 | 15 (6 acceptance, 1 unit, 8 usage) | 35 (14 acceptance, 2 unit, 19 usage) |
| After T4 | 15 (6 acceptance, 1 unit, 8 usage) | 36 (13 acceptance, 2 unit, 21 usage) |
| After T5 | 15 (6 acceptance, 1 unit, 8 usage) | 29 (13 acceptance, 2 unit, 14 usage) |

Faults caught: 36 of 38 in the baseline, 38 of 38 on the final suite. No fault caught in the baseline survives. The challenger's 13 faults (`elysia.challenge.md`): 8 caught after T3, 12 after T4; the survivor is `ch-missing-run-state-gives-409` (below).

Node coverage of `packages/elysia/src` (Vitest, Node 22, after T4). Whole suite: `plugin.ts` 100 % lines, 96.22 % branches; `resume.ts` 98.7 % lines, 91.2 % branches. Usage tests alone: 98.57 % lines and 88.2 % branches over the package (`plugin.ts` 98.41 % and 94.33 %, `resume.ts` 98.7 % and 85.6 %). Thresholds unchanged (90 % lines, 85 % branches).

## T5 minimality

FR-USE5 (lugos-aj9.5). The report on main flagged 11 elysia tests with no fault alone, no export alone and no automatic reason. Decisions:

| Flagged test | Decision |
|---|---|
| `unit/resume.test.ts`, `isoTime` | Fault added: `min-iso-time-era-end` (the last day of a 400-year era, such as 2000-02-29). Only this test catches it; the usage tests see dates in 2200 |
| `approve-edit-or-deny-a-tool-call`, approving an edited input | Merged into the partial-resume test of the same file. That test now also asserts the first interrupt (both requests, `expiresAt` in ISO 8601) and that nothing runs before a human answers; it already asserted the edited input and the context `start` gives the resume |
| `approve-edit-or-deny-a-tool-call`, a request past its time to live | Merged into the deny-or-cancel test, as a third case (`expired`) |
| `ask-the-user-through-a-form`, decline, cancel and cancelled interrupt | Merged into the file's first test, as a loop over three more runs |
| `decide-who-may-answer`, approve but not edit | Merged into the refusals test: its policy is now "editors approve as is only", with an edited answer refused (403) and the final approval as is |
| `decide-who-may-answer`, only exactly `true` consents | Merged into the refusals test (`'yes'`, `1`, `{}` give 403) |
| `decide-who-may-answer`, the typed hooks | Merged into the per-tool policy test (`expectTypeOf`, `@ts-expect-error` on an `assign` returning a list) |
| `decide-who-may-answer`, policy per tool and `assign` by actor | Fault added: `min-can-answer-not-awaited` (README: "only `true`, awaited, consents"). Its `canAnswer` is now asynchronous, the only one in the suite |
| `keep-conversations-on-the-server` | Fault added: `min-conversations-need-approvals` (README: the store is "passed to every handler"). It is the only test that uses conversations without approvals |
| `wrap-the-approval-desk`, the publishing freeze | Merged with the file's other test into one: `forbidden`, `invalid`, `missing`, `conflict` |
| `wrap-the-approval-desk`, `invalid`, `missing` and `conflict` | Merged (see above) |

The catalogue grows from 51 to 54 faults (three `min-` faults appended). On the final suite 53 are caught; `ch-missing-run-state-gives-409` still survives (see Survivors). No fault caught on main's `elysia.final.json` survives. The regenerated minimality report lists no flagged elysia test (0 of 29).

Tests after T5: 29 (13 acceptance, 2 unit, 14 usage), down from 36.

## Survivors

The two baseline survivors are now caught by natural usage tests:

- `unknown-request-among-known-not-404`: `decide-who-may-answer`, a resume naming an unknown request beside a known one gets 404.
- `resume-bound-to-route-key-not-agent-name`: `approve-edit-or-deny-a-tool-call` mounts the agent `writer` under the route name `newsroom`, so every resume there fails if the run is bound to the route name.

Catalogue entries reported as doubtful (the catalogue is T2's and is unchanged):

- `pending-interrupt-loses-tool-input`: its guarantee says the pending request "carries its tool call's input as JSON text" in the interrupt outcome, but `@lugos/ag-ui` maps an `ApprovalRequest` to an AG-UI interrupt without `call.input` (only `toolCallId`), so no HTTP response shows the input. The fault is unobservable through the public API; the kept internal `requestOf` test catches it, so FR-USE4 holds.
- `outcome-unknown-edited-input-accepted` and `elicitation-accept-skips-one-form-issue` (and `elicitation-answered-by-non-asker`, and the challenger's `ch-resend-by-other-actor-accepted`) are masked by the desk of `@lugos/hitl`, which refuses the same answer when it is written (400 or 403). The status code alone cannot catch them; the usage tests catch them by asserting that `canAnswer` is never asked, the order the README promises.
- `pending-interrupt-loses-tool-input` is confirmed unobservable by the challenger and the coordinator: it stays recorded here only, and the catalogue is unchanged.

The challenger's survivor `ch-missing-run-state-gives-409` was recorded here as equivalent in practice (corrected under Judge findings: a wrapped desk reaches it without a race, and it is now caught): a record whose run has no state reads as another agent's run at the lookups (`desk.runAgent` gives `undefined`) and gets 404 there (`plugin.ts`, step 3), so the `missing` reason of `resumeOptions` is reached only if the state disappears between the lookups and the claim, a race no usage test can schedule without a store double timed to that window.

## Defects found in `src/`

None.

## T6 cold reader

T6 cold reader (`lugos-aj9.6`, FR-USE7): serve-an-agent-over-http now says in its header and in FR-EL7 that without `prefix` the plugin serves `POST /agents/<name>/runs` (and `GET /approvals`), and asserts the 200 of that route. Report: [elysia.final.json](elysia.final.json), 53 of 54 caught, none lost; `ch-missing-run-state-gives-409` survived already before T6.

## Judge findings

M10 judgment (`lugos-aj9.7`): F1, F4 and F8 fixed in the usage tests; `src/` unchanged. **F1:** `approve-edit-or-deny-a-tool-call` now has the editor resend her edited answer with the input changed only inside a list (fewer tags, an object for the list, a list for the whole input): each gets 409 before `canAnswer` is asked (README, 409 row). Fault added: `min-edited-array-differs` (the array branch of the deep comparison reads any two arrays as equal), caught by this test alone, as the deleted `planResume` rows did before M10. **F4:** `wrap-the-approval-desk` now wraps a desk whose `resumeOptions` answers `{ ready: false, reason: 'missing' }` and asserts the 404 the README's status table gives a run whose state the store does not hold; `ch-missing-run-state-gives-409` is caught, so the Survivors section's "equivalent in practice, reachable only through a race" was wrong: a wrapped desk reaches it without any race. **F8:** the desks of the usage tests use `fixedClock(0)` instead of `Date.now()` (none depends on the real time), and six titles over 400 characters are now at most 300, their criterion IDs kept. Report: [elysia.final.json](elysia.final.json), 55 of 55 caught, no survivor, none lost.

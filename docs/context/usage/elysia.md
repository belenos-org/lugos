# Usage registry: `@lugos/elysia`

M10, task T3 (D-1). The usage tests of `@lugos/elysia` in [`packages/elysia/test/usage/`](../../../packages/elysia/test/usage/), what each one documents, and what became of every test that existed before them. The fault reports are [`elysia.baseline.json`](elysia.baseline.json) (T2, on the suite before any change) and [`elysia.writer.json`](elysia.writer.json) (this task, on the final suite), both from the catalogue [`scripts/faults/elysia.json`](../../../scripts/faults/elysia.json).

## User tasks, exports and usage tests

The entry point `@lugos/elysia` exports `lugos`, `LugosOptions` and `LugosApprovals`. `check-usage` reports 3/3 used, 0 excluded, 0 missing, so [`exclusions.json`](../../../packages/elysia/test/usage/exclusions.json) is empty.

| User task | Exports used | Guide or README section | Usage test |
|---|---|---|---|
| Mount an agent and run it over AG-UI; custom frames with `activities`; refusals before a run; configuration errors at start-up | `lugos`, `LugosOptions` | Guide, [A complete program](../../guides/elysia.md#a-complete-program); README, Options | `serve-an-agent-over-http.test.ts` |
| Approve, edit or deny a tool call; cancel; a request past its time to live; answer the requests of a run one at a time | `lugos` | Guide, [A complete program](../../guides/elysia.md#a-complete-program); README, Resume entries | `approve-edit-or-deny-a-tool-call.test.ts` |
| Decide who may answer: `actor`, `canAnswer`, `assign`, the order of the checks, refusals that write nothing | `lugos`, `LugosApprovals` | Guide, [Failure cases](../../guides/elysia.md#failure-cases); README, Security notes | `decide-who-may-answer.test.ts` |
| Ask the user through a form (`askTool()`, MCP `ElicitResult`) | `lugos` | README, Resume entries (no guide section runs it over HTTP) | `ask-the-user-through-a-form.test.ts` |
| Show a reviewer their queue, `GET <prefix>/approvals` | `lugos`, `LugosApprovals` | Guide, [A complete program](../../guides/elysia.md#a-complete-program) (step 2) | `list-the-approval-queue.test.ts` |
| Keep conversations on the server, keyed by user and thread | `lugos` | README, Security notes (no guide section runs it over HTTP) | `keep-conversations-on-the-server.test.ts` |
| Serve durable runs and recover one whose process died | `lugos` | README, [Durable runs](../../../packages/elysia/README.md#durable-runs) | `recover-a-durable-run.test.ts` |
| Give the plugin a desk of your own and know what each desk refusal becomes | `lugos` | README, Routes and status codes | `wrap-the-approval-desk.test.ts` |

## Pre-existing tests and their decisions

Before this task the package had 66 tests in 9 files (bun counts each `it.each` row): 15 acceptance tests, 51 unit tests. The usage files found uncommitted in the worktree (5 files, 12 tests, from an interrupted writer) were reviewed and kept, with their type assertions (`as T`) removed, a type error fixed, and the checks added below.

| File, test | Decision | Reason | Faults it caught in the baseline | Where they are caught now |
|---|---|---|---|---|
| `acceptance/plugin.test.ts`, FR-EL1 | kept | Criterion carrier; holds the suite-wide `denyNetwork` assertion (G-2) | none alone | — |
| `acceptance/plugin.test.ts`, FR-EL2 | kept | Criterion carrier; abort and detach behaviour through the official client, which a usage test cannot import from the archives | resume-context-dropped, resume-model-dropped | itself and others |
| `acceptance/plugin.test.ts`, FR-EL3 | kept | Criterion carrier; the official client's `buildResumeArray` | approved-edited-input-dropped, expires-at-milliseconds-two-digits, interrupt-expires-at-is-created-at, resume-context-dropped, resume-model-dropped | itself, and the usage tests in the table below |
| `acceptance/plugin.test.ts`, FR-EL4 | kept | Criterion carrier | approved-edited-input-dropped, requests-of-two-runs-accepted, unknown-request-404-before-actor, can-answer-truthy-consents, can-answer-does-not-see-edited-input, start-response-on-resume-becomes-500, resume-context-dropped, resume-model-dropped | itself, and `decide-who-may-answer` |
| `acceptance/plugin.test.ts`, FR-EL5 | kept | Criterion carrier; the only test of a resume posted to another agent's route | approval-cancelled-reason-misspelt, requests-of-two-runs-accepted, expired-record-reads-as-contradicted, expires-at-milliseconds-two-digits, resume-on-other-agent-route-accepted, resume-context-dropped, resume-model-dropped, claimed-run-gives-404 | itself (resume-on-other-agent-route-accepted only here) |
| `acceptance/plugin.test.ts`, FR-EL6 | merged | Its scenario (queue order, other assignee, expired request, 401, generic 500) is the usage test `list-the-approval-queue.test.ts`, which now carries the ID FR-EL6 | queue-actor-response-replaced-by-403, queue-error-leaks-message | `list-the-approval-queue` |
| `acceptance/plugin.test.ts`, FR-EL7 | kept | Criterion carrier | missing-assign-hook-accepted, duplicate-agent-names-accepted, unknown-agent-gives-400 | itself and `serve-an-agent-over-http` |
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
| `unit/plugin.test.ts`, "passes activities to the handler and serves its routes under the prefix" | rewritten | `serve-an-agent-over-http`, first test | activities-not-passed | `serve-an-agent-over-http` |
| `unit/plugin.test.ts`, "lists a pending unknown-outcome request again…" | rewritten | `recover-a-durable-run` (a resend lists the unknown-outcome request again, with its key) | resume-durable-port-dropped | FR-DU5, FR-DU8, `recover-a-durable-run` |
| `unit/resume.test.ts`, `answerOf` (14 rows) | deleted | Internal; every answer form is shown through a resume in the usage tests | approval-cancelled-reason-misspelt, approved-edited-input-dropped, denied-reason-dropped | `approve-edit-or-deny-a-tool-call` and others |
| `unit/resume.test.ts`, `planResume` (10 rows) | deleted | Internal; each refusal is shown through a resume | requests-of-two-runs-accepted, repeated-request-accepted, outcome-unknown-edited-input-accepted, approved-edited-input-dropped, denied-reason-dropped, expired-record-reads-as-contradicted, resend-with-edited-input-contradicts | `decide-who-may-answer` (repeated, two runs, unknown beside known), `recover-a-durable-run` (input on an unknown-outcome request, 400 before `canAnswer`), `approve-edit-or-deny-a-tool-call` (expired; an edited answer sent again with the next one) |
| `unit/resume.test.ts`, elicitation answers (15 rows) | deleted | Internal; shown by `ask-the-user-through-a-form` and FR-ASK6/7/9 | elicitation-cancelled-reads-as-decline, elicitation-accept-skips-one-form-issue, elicitation-decline-rejected, elicitation-answered-by-non-asker | `ask-the-user-through-a-form` (content that breaks the form gets 400 before `canAnswer` is asked), FR-ASK7, FR-ASK9 |
| `unit/resume.test.ts`, `requestOf` "rebuilds a tool request…" | kept (internal) | Guards an invariant no public seam shows: see the survivors section | pending-interrupt-loses-tool-input | itself |
| `unit/resume.test.ts`, `requestOf` elicitation and unknown-outcome (2) | deleted | Their other fault is caught by FR-ASK6 and FR-MI5; the unknown-outcome request listed again is shown by `recover-a-durable-run` | pending-interrupt-loses-tool-input, pending-interrupt-loses-elicitation | the kept `requestOf` test; FR-ASK6, FR-MI5 |
| `unit/resume.test.ts`, `isoTime` | kept (internal) | Hand-written calendar arithmetic checked against `toISOString` on edge and seeded dates from year 0 to 9999; a usage test sees one date per run | expires-at-milliseconds-two-digits | itself and others |

The support files `test/support/client.ts`, `runs.ts` and `durable.ts` stay: the kept acceptance tests use them. The acceptance tests still import `../../src/index.ts`, the entry point's source, so the Node coverage of `src/` comes from them and the two internal tests; the usage tests import the built `dist/` and add no coverage.

Criterion IDs moved: FR-EL6, from `acceptance/plugin.test.ts` to `usage/list-the-approval-queue.test.ts`. Every other ID stays where it was; `check-criteria` is green.

## Counts

| | Files | Tests |
|---|---|---|
| Before | 9 (6 acceptance, 3 unit) | 66 (15 acceptance, 51 unit) |
| After | 15 (6 acceptance, 1 unit, 8 usage) | 35 (14 acceptance, 2 unit, 19 usage) |

Faults caught: 36 of 38 in the baseline, 38 of 38 on the final suite. No fault caught in the baseline survives.

Node coverage of `packages/elysia/src` after the change (Vitest, Node 22): `plugin.ts` 98.41 % lines, 90.56 % branches; `resume.ts` 93.5 % lines, 83.2 % branches; the package's thresholds (90 % lines, 85 % branches, over the package) still pass, and the thresholds are unchanged.

## Survivors

The two baseline survivors are now caught by natural usage tests:

- `unknown-request-among-known-not-404`: `decide-who-may-answer`, a resume naming an unknown request beside a known one gets 404.
- `resume-bound-to-route-key-not-agent-name`: `approve-edit-or-deny-a-tool-call` mounts the agent `writer` under the route name `newsroom`, so every resume there fails if the run is bound to the route name.

Catalogue entries reported as doubtful (the catalogue is T2's and is unchanged):

- `pending-interrupt-loses-tool-input`: its guarantee says the pending request "carries its tool call's input as JSON text" in the interrupt outcome, but `@lugos/ag-ui` maps an `ApprovalRequest` to an AG-UI interrupt without `call.input` (only `toolCallId`), so no HTTP response shows the input. The fault is unobservable through the public API; the kept internal `requestOf` test catches it, so FR-USE4 holds.
- `outcome-unknown-edited-input-accepted` and `elicitation-accept-skips-one-form-issue` (and `elicitation-answered-by-non-asker`) are masked by the desk of `@lugos/hitl`, which refuses the same answer when it is written (400 or 403). The status code alone cannot catch them; the usage tests catch them by asserting that `canAnswer` is never asked, the order the README promises.

## Defects found in `src/`

None.

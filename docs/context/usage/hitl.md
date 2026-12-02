# Usage registry: `@lugos/hitl` (M10, D-1)

The usage tests of `@lugos/hitl` live in [packages/hitl/test/usage/](../../../packages/hitl/test/usage/). Each file is a complete offline program for one user task; it imports lugos only through `@lugos/*` entry points and runs its agents on `@lugos/testing`'s `fakeModel`. Fault reports: [hitl.baseline.json](hitl.baseline.json) (the suite before M10) and [hitl.writer.json](hitl.writer.json) (the suite below), both from the catalogue [scripts/faults/hitl.json](../../../scripts/faults/hitl.json).

## User tasks

| User task | Exports used | Guide section | Usage test |
|---|---|---|---|
| Store what a reviewer needs when a run pauses: tool, input, effect, reason, assignees, expiry; record the same events twice safely | `createApprovals`, `memoryApprovalStore` | [The steps](../../guides/hitl.md#the-steps) (step 3) | [record-approval-requests.test.ts](../../../packages/hitl/test/usage/record-approval-requests.test.ts) |
| Answer a request: approve, approve an edited input, deny with a reason; read ok, repeat, conflict, expired and missing | `createApprovals`, `memoryApprovalStore`, `AnswerOutcome` | [A complete program](../../guides/hitl.md#a-complete-program), [Failure cases](../../guides/hitl.md#failure-cases) | [answer-an-approval-request.test.ts](../../../packages/hitl/test/usage/answer-an-approval-request.test.ts) |
| Pause before a tool call, resume exactly once when every request is answered; agent check, giving a claim back, unrecorded requests | `createApprovals`, `memoryApprovalStore`, `ApprovalDesk`, `DeskOptions`, `RecordOptions`, `AnswerInput`, `InterruptEvent`, `ResumeReadiness` | [A complete program](../../guides/hitl.md#a-complete-program), [The steps](../../guides/hitl.md#the-steps) (steps 6 and 7) | [approve-a-tool-call-later.test.ts](../../../packages/hitl/test/usage/approve-a-tool-call-later.test.ts) |
| Let unanswered requests expire, without a timer | `createApprovals`, `memoryApprovalStore` | [Failure cases](../../guides/hitl.md#failure-cases) | [let-unanswered-requests-expire.test.ts](../../../packages/hitl/test/usage/let-unanswered-requests-expire.test.ts) |
| Show each reviewer the requests waiting for them | `createApprovals`, `memoryApprovalStore` | [A complete program](../../guides/hitl.md#a-complete-program) (step 4) | [list-a-reviewers-queue.test.ts](../../../packages/hitl/test/usage/list-a-reviewers-queue.test.ts) |
| Keep approvals across process restarts | `createApprovals`, `memoryApprovalStore`, `MemoryApprovalStore`, `MemoryApprovalStoreJSON` | [A complete program](../../guides/hitl.md#a-complete-program) (step 3), [The steps](../../guides/hitl.md#the-steps) (step 4) | [survive-a-process-restart.test.ts](../../../packages/hitl/test/usage/survive-a-process-restart.test.ts) |
| Let the model ask the user a question through an MCP form, and give it the answer | `askTool`, `createApprovals`, `memoryApprovalStore` | none in the guide; README [Asking the user](../../../packages/hitl/README.md#asking-the-user) | [ask-the-user-a-question.test.ts](../../../packages/hitl/test/usage/ask-the-user-a-question.test.ts) |
| Check a form before showing it and an answer before sending it | `parseElicitation`, `checkElicitation`, `Parsed`, `askTool` | none; README [API surface](../../../packages/hitl/README.md#api-surface) | [check-a-form-and-its-answer.test.ts](../../../packages/hitl/test/usage/check-a-form-and-its-answer.test.ts) |
| Recover a run whose process died, without paying twice | `createApprovals`, `memoryRunStore`, `memoryApprovalStore`, `DurableRuns`, `DurableDesk`, `DurableReadiness` | none in the guide (step 7 points to the README); README [Durable runs](../../../packages/hitl/README.md#durable-runs) | [recover-a-run-after-a-crash.test.ts](../../../packages/hitl/test/usage/recover-a-run-after-a-crash.test.ts) |
| Answer "what is my run doing?" and serve runs as MCP or A2A tasks | `runStatus`, `mcpTaskStatus`, `a2aTaskState`, `RunStatus`, `FinishedStopReason`, `McpTaskStatus`, `A2aTaskState`, `createApprovals`, `memoryRunStore` | none; README [Run status and task statuses](../../../packages/hitl/README.md#run-status-and-task-statuses) | [report-a-run-as-a-task.test.ts](../../../packages/hitl/test/usage/report-a-run-as-a-task.test.ts) |

**Export coverage** (`check-usage`): `@lugos/hitl .: 26/26 used, 0 excluded, 0 missing`. [exclusions.json](../../../packages/hitl/test/usage/exclusions.json) is therefore empty.

The usage tests import only `@lugos/core`, `@lugos/hitl`, `@lugos/testing` and `vitest`; no new dependency.

## Pre-existing tests and their decisions

Before M10: 82 tests in 11 files (`test/acceptance/` 26 in 7 files, `test/unit/` 56 in 4 files), plus the helpers `test/support/runs.ts`, `test/support/kill-points.ts` and the fixture `test/fixtures/task-states.ts`. After: 144 tests in 20 files: 66 usage tests in 10 files, 19 acceptance tests in 7 files, 59 internal tests in 3 files (`test/internal/`). The helpers and the fixture stay; `support/runs.ts` lost its unused `countingSaves`.

**Why the internal tests stay.** `vitest.config.ts` enforces 90 % of lines and 85 % of branches over `packages/hitl/src/**` on Node. The usage tests import `dist/`, which that coverage does not measure: with the old unit tests deleted and FR-H1 to FR-H6 and FR-ASK4 moved to usage tests, the suite fell to 84 % of lines and 75 % of branches over `src/`. The old unit tests therefore move to `test/internal/` with five added cases, and the Node coverage of `src/` is the baseline's exactly: 100 % of lines, 99.34 % of branches, 100 % of functions (measured with Vitest on Node 22 over the same files, before and after). G-2 holds. Every internal test has a usage counterpart listed below; the cost is that the form tables of `checkElicitation` appear in both suites.

| Pre-existing test | Decision | Reason | Faults it caught (baseline) | Caught now by |
|---|---|---|---|---|
| `acceptance/approvals.test.ts` FR-H1 | rewritten | usage format; the "state stored once" clause is read from the store's run version instead of a counting store double, and a late recording after the claim shows what that rule protects | record-drops-tool-effect, record-saves-state-every-time | record-approval-requests (FR-H1, "…recorded again late…"), acceptance FR-H8 |
| `acceptance/approvals.test.ts` FR-H2 | rewritten | usage format; adds the same answer from another reviewer (conflict) and `missing` | expiry-at-expires-at-still-pending, answer-after-expiry-written | answer-an-approval-request (FR-H2), internal `answer` |
| `acceptance/approvals.test.ts` FR-H3 | rewritten | usage format; restarts after each step, so the answer and the claim survive too | none | survive-a-process-restart (FR-H3) |
| `acceptance/approvals.test.ts` FR-H4 | rewritten | usage format | resume-does-not-claim | approve-a-tool-call-later (FR-H4) |
| `acceptance/approvals.test.ts` FR-H5 | rewritten | usage format; asserts the instant before and at `expiresAt` | expiry-at-expires-at-still-pending | let-unanswered-requests-expire (FR-H5) |
| `acceptance/approvals.test.ts` FR-H6 | rewritten | usage format; adds an assignee with no request | none | list-a-reviewers-queue (FR-H6) |
| `acceptance/approvals.test.ts` FR-H7 | kept | contract suite of `@lugos/testing` (G-2) | record-overwrites-pending-request | same test |
| `acceptance/approvals.test.ts` FR-DU3 | kept | contract suite (G-2) | record-overwrites-pending-request | same test |
| `acceptance/approval-effect.test.ts` FR-H8 | kept | contract suite (G-2); the effect is also shown by record-approval-requests | record-drops-tool-effect, record-overwrites-pending-request | same test, record-approval-requests (FR-H1) |
| `acceptance/ask.test.ts` FR-ASK3 | kept | conformance suite of MCP's form schema, every primitive (G-2) | ask-default-name-changed, ask-invalid-input-interrupts, parse-extra-input-key-accepted | same test, ask-the-user-a-question, check-a-form-and-its-answer |
| `acceptance/ask.test.ts` FR-ASK4 | rewritten | usage format, one program with comments per stage; the same then clause | record-elicitation-without-asker-accepted, answer-elicitation-from-anyone, answer-elicitation-invalid-content-accepted, ask-default-name-changed | ask-the-user-a-question (FR-ASK4), internal `the desk with elicitations` |
| `acceptance/durable-config.test.ts` FR-LS5 | kept | imports `src/` in a fresh module scope to prove the import has no side effect; no public seam shows that | durable-config-fractional-lease-accepted | same test, recover-a-run-after-a-crash ("…misconfigured…") |
| `acceptance/durable-runs.test.ts` FR-RS2 | kept | contract suite (G-2) | none | same test |
| `acceptance/durable-runs.test.ts` FR-LS4 | kept | lease fencing through store doubles and misused save ports | save-port-reused-for-second-run, durable-unrecorded-resumes-denied | same test, recover-a-run-after-a-crash |
| `acceptance/durable-runs.test.ts` "keeps two ADR 0008 rules for direct desk users…" | kept | regression test of a fixed defect (M5 judge findings, G-2) | resume-other-agent-allowed, save-port-interrupt-keeps-lease | same test, approve-a-tool-call-later |
| `acceptance/durable-runs.test.ts` FR-DU1, FR-DU2, FR-DU6, FR-DU7 | kept | criteria of M5 that need store doubles or the kill-point harness; recover-a-run-after-a-crash shows the user-facing part | durable-record-without-run-record-accepted, durable-ended-read-as-claimed, durable-unrecorded-resumes-denied, durable-resume-forgets-journal, durable-release-restarted-run-not-interrupted, save-port-interrupt-keeps-lease | same tests, recover-a-run-after-a-crash |
| `acceptance/kill-points.test.ts` FR-KP1, FR-KP4, FR-KP5, FR-LS1 | kept | outer acceptance checks of M5 over the kill-point harness | restart-loses-answered-records, durable-ended-read-as-claimed, durable-unrecorded-resumes-denied, durable-resume-forgets-journal, save-port-interrupt-keeps-lease | same tests, survive-a-process-restart, recover-a-run-after-a-crash |
| `acceptance/task-status.test.ts` FR-TS1, FR-TS2 | kept | conformance suites against the vendored MCP and A2A enums (G-2) | mcp-status-aborted-completed, task-state-denied-not-rejected, task-state-interrupted-working | same tests, report-a-run-as-a-task |
| `acceptance/task-status.test.ts` FR-TS3 | kept | criterion on `runStatus`; Node coverage | run-status-live-at-lease-expiry, run-status-drops-output | same test, report-a-run-as-a-task |
| `unit/approvals.test.ts` `record`: ttl and two runs; nothing without interrupt; conflict on an existing requestId | kept (internal), moved to `test/internal/` | Node coverage | record-accepts-zero-ttl, record-overwrites-pending-request | same tests, let-unanswered-requests-expire, approve-a-tool-call-later, record-approval-requests |
| `unit/approvals.test.ts` `record`: "records a middleware interrupt without tool call fields, and keeps an input that is not JSON as text" | kept (internal) | Node coverage; the middleware half is now a usage test, the text half needs a hand-built interrupt event, so it stays internal | none | same test, record-approval-requests ("…a middleware that pauses the run…") |
| `unit/approvals.test.ts` `answer`: missing; edited; denial with reason; concurrent answers | kept (internal) | Node coverage | answer-edited-stored-as-approved, resume-drops-edited-input, resume-drops-denial-reason | same tests, answer-an-approval-request |
| `unit/approvals.test.ts` `answer`: "returns conflict when the store reports a newer version of a still pending record" | kept (internal) | Node coverage of the race branch, reachable only through a store double | none | same test |
| `unit/approvals.test.ts` `resumeOptions`: missing and claimed; no record resumes denied | kept (internal) | Node coverage | resume-does-not-claim, resume-missing-record-approved | same tests, approve-a-tool-call-later |
| `unit/approvals.test.ts` `resumeOptions`: "returns missing for a run recorded by another agent…" and "…even while its requests are pending" | kept (internal) | regression tests of a fixed defect (`Resume a run only on its own agent's route`, G-2) | resume-other-agent-allowed | same tests, approve-a-tool-call-later ("…recorded by agent "ops"…") |
| `unit/approvals.test.ts` `resumeOptions`: "resumes as denied a request whose stored record belongs to another run or tool call" | kept (internal), and rewritten as a usage test | regression test of a fixed defect (M2 judge findings, G-2) | resume-missing-record-approved | same test, approve-a-tool-call-later ("…never recorded, or whose stored record belongs to another run…") |
| `unit/approvals.test.ts` `runAgent` | kept (internal) | regression test of a fixed defect (M3 judge findings, G-2) | none | same test, approve-a-tool-call-later |
| `unit/approvals.test.ts` `queue and get` | kept (internal) | Node coverage | expiry-at-expires-at-still-pending, queue-includes-expired | same test, list-a-reviewers-queue |
| `unit/approvals.test.ts` `memoryApprovalStore` restores claims | kept (internal) | Node coverage | resume-does-not-claim | same test, survive-a-process-restart |
| `unit/approvals.test.ts` `sameJson` | kept (internal) | an internal function with no export; its key-order rule is shown by the edited-answer usage test | none | same test, answer-an-approval-request ("…in another key order is a repeat…") |
| `unit/elicitation.test.ts` `checkElicitation` (1 + 14 + 16 cases) | kept (internal), and rewritten as usage tables | Node coverage of every form rule | check-string-length-in-code-units, check-unasked-key-accepted, check-integer-accepts-fraction | same tests, check-a-form-and-its-answer |
| `unit/elicitation.test.ts` `askTool` (2 tests) | kept (internal) | Node coverage | ask-resume-skips-content-check, ask-invalid-input-interrupts | same tests, ask-the-user-a-question ("…resumes without the desk…", "…its own name…"), check-a-form-and-its-answer |
| `unit/elicitation.test.ts` `the desk with elicitations` (3 tests) | kept (internal) | Node coverage | ask-default-name-changed, resume-drops-denial-reason, resume-does-not-claim, release-ignores-version | same tests, ask-the-user-a-question, approve-a-tool-call-later ("…the claim is released with its version…") |
| `unit/entry-point.test.ts` | deleted | caught no fault and carried no criterion; the export list is guarded by the `api/` snapshot and by `check-usage` (26/26 used) | none | n/a |
| `unit/task-status.test.ts` "reads an end without output, an interrupted end and an ended record without its end" | kept (internal), and merged into a usage test | Node coverage | none | same test, report-a-run-as-a-task ("…records a run store may hold from another writer…") |

Internal cases added for the Node coverage the moved acceptance tests used to give: `record` of one interrupt event given alone and its expired answer (`answer`), an expired request resumed as denied and two concurrent `resumeOptions` (`resumeOptions`), an elicitation recorded without asker, answered by another actor and declined, and an accepted elicitation resumed with its content (`the desk with elicitations`).

Criterion IDs: FR-H1 to FR-H6 moved from `test/acceptance/approvals.test.ts`, and FR-ASK4 from `test/acceptance/ask.test.ts`, to the usage tests named above; `check-criteria` stays green (M2 34/34, M4 33/33). No other document names the old test paths.

## Fault report

Baseline: 38 caught, 1 survived (answer-repeat-by-other-actor-ok). Final ([hitl.writer.json](hitl.writer.json)): 39 caught, 0 survived. Every fault caught in the baseline is caught in the final suite (FR-USE4).

- **Survivor newly caught.** answer-repeat-by-other-actor-ok: answer-an-approval-request (FR-H2) has a second reviewer send the same answer as the first, which must be a conflict.
- **Caught by a usage test.** 37 of the 39 faults are caught by at least one usage test. The other two, durable-release-restarted-run-not-interrupted and save-port-reused-for-second-run, are lease edge cases (releasing a durable claim, reusing a save port for a second run) caught by FR-DU6 and FR-LS4 in `acceptance/durable-runs.test.ts`, which stay.

No catalogue entry looked wrong.

## Defects found in `src/`

None.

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
| Recover a run whose process died, without paying twice; give back a durable claim; route a resume to its own agent | `createApprovals`, `memoryRunStore`, `memoryApprovalStore`, `runStatus`, `DurableRuns`, `DurableDesk`, `DurableReadiness` | none in the guide (step 7 points to the README); README [Durable runs](../../../packages/hitl/README.md#durable-runs) | [recover-a-run-after-a-crash.test.ts](../../../packages/hitl/test/usage/recover-a-run-after-a-crash.test.ts) |
| Answer "what is my run doing?" and serve runs as MCP or A2A tasks | `runStatus`, `mcpTaskStatus`, `a2aTaskState`, `RunStatus`, `FinishedStopReason`, `McpTaskStatus`, `A2aTaskState`, `createApprovals`, `memoryRunStore` | none; README [Run status and task statuses](../../../packages/hitl/README.md#run-status-and-task-statuses) | [report-a-run-as-a-task.test.ts](../../../packages/hitl/test/usage/report-a-run-as-a-task.test.ts) |

**Export coverage** (`check-usage`): `@lugos/hitl .: 26/26 used, 0 excluded, 0 missing`. [exclusions.json](../../../packages/hitl/test/usage/exclusions.json) is therefore empty.

The usage tests import only `@lugos/core`, `@lugos/hitl`, `@lugos/testing` and `vitest`; no new dependency.

## Pre-existing tests and their decisions

Before M10: 82 tests in 11 files (`test/acceptance/` 26 in 7 files, `test/unit/` 56 in 4 files), plus the helpers `test/support/runs.ts`, `test/support/kill-points.ts` and the fixture `test/fixtures/task-states.ts`. After T3: 144 tests in 20 files (66 usage, 19 acceptance, 59 internal). After the challenge (T4): **84 tests in 17 files**: 65 usage tests in 10 files and 19 acceptance tests in 7 files; `test/internal/` is gone. The helpers and the fixture stay; `support/runs.ts` lost its unused `countingSaves`.

**Coverage without internal tests.** Since main's `44883bc`, Vitest resolves `@lugos/*` to `src/`, so the usage tests count toward the Node coverage of `packages/hitl/src` (thresholds 90 % of lines, 85 % of branches, unchanged). At T3 the old unit tests had moved to `test/internal/` only to carry that coverage; the challenge (C1) showed them redundant and they are deleted. Node 22 coverage of `src/`: usage tests alone 98.79 % of lines and 96.06 % of branches; the whole suite 99.69 % of lines and 98.68 % of branches (baseline 100 % and 99.34 %). What is no longer covered: `requests.ts:83` (a tool call input that is not JSON, which the core never emits), `approvals.ts:179` (a store answering `conflict` on a still pending record, reachable only through a store double) and the `answer === undefined` branch of `ask-tool.ts:63`; none carries a fault or a criterion. G-2 holds: the thresholds pass, and the regression tests of fixed defects live on as usage tests.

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
| `acceptance/task-status.test.ts` FR-TS3 | kept | criterion of M5 on `runStatus` with exact lease instants | run-status-live-at-lease-expiry, run-status-drops-output | same test, report-a-run-as-a-task |
| `unit/approvals.test.ts` `record`: ttl and two runs; nothing without interrupt; conflict on an existing requestId | deleted (T4) | the same cases are usage tests | record-accepts-zero-ttl, record-overwrites-pending-request | let-unanswered-requests-expire, approve-a-tool-call-later, record-approval-requests |
| `unit/approvals.test.ts` `record`: "records a middleware interrupt without tool call fields, and keeps an input that is not JSON as text" | deleted (T4) | the middleware half is a usage test; the text half needs a hand-built interrupt event the core never emits (`requests.ts:83`, now uncovered) | none | record-approval-requests ("…a middleware that pauses the run…") |
| `unit/approvals.test.ts` `answer`: missing; edited; denial with reason; concurrent answers | deleted (T4) | near-literal copies of usage tests | answer-edited-stored-as-approved, resume-drops-edited-input, resume-drops-denial-reason | answer-an-approval-request |
| `unit/approvals.test.ts` `answer`: "returns conflict when the store reports a newer version of a still pending record" | deleted (T4) | a store race reachable only through a store double; no fault, no criterion (`approvals.ts:179`, now uncovered) | none | n/a |
| `unit/approvals.test.ts` `resumeOptions`: missing and claimed; no record resumes denied | deleted (T4) | usage counterparts | resume-does-not-claim, resume-missing-record-approved | approve-a-tool-call-later |
| `unit/approvals.test.ts` `resumeOptions`: "returns missing for a run recorded by another agent…" and "…even while its requests are pending" | rewritten (T4: internal copy deleted) | regression test of a fixed defect (`Resume a run only on its own agent's route`, G-2), kept as a usage test | resume-other-agent-allowed | approve-a-tool-call-later ("…recorded by agent "ops"…"), recover-a-run-after-a-crash ("…released at its version…", on a durable desk) |
| `unit/approvals.test.ts` `resumeOptions`: "resumes as denied a request whose stored record belongs to another run or tool call" | rewritten (T4: internal copy deleted) | regression test of a fixed defect (M2 judge findings, G-2), kept as a usage test with both variants | resume-missing-record-approved | approve-a-tool-call-later ("…never recorded, or whose stored record belongs to another run…") |
| `unit/approvals.test.ts` `runAgent` | rewritten (T4: internal copy deleted) | regression test of a fixed defect (M3 judge findings, G-2), kept as a usage test | none | approve-a-tool-call-later, recover-a-run-after-a-crash (`runAgent` on a durable desk) |
| `unit/approvals.test.ts` `queue and get` | deleted (T4) | usage counterpart | expiry-at-expires-at-still-pending, queue-includes-expired | list-a-reviewers-queue |
| `unit/approvals.test.ts` `memoryApprovalStore` restores claims | deleted (T4) | usage counterpart | resume-does-not-claim | survive-a-process-restart |
| `unit/approvals.test.ts` `sameJson` | deleted (T4) | an internal function; its rules (key order, extra keys) are now asserted through `desk.answer` (C2) | none (challenger's ch-same-json-ignores-extra-keys) | answer-an-approval-request ("…any other edit is a conflict…") |
| `unit/elicitation.test.ts` `checkElicitation` (1 + 14 + 16 cases) | deleted (T4) | the same tables are a usage test | check-string-length-in-code-units, check-unasked-key-accepted, check-integer-accepts-fraction | check-a-form-and-its-answer |
| `unit/elicitation.test.ts` `askTool` (2 tests) | deleted (T4) | usage counterparts; the `answer === undefined` branch of `ask-tool.ts:63` is now uncovered | ask-resume-skips-content-check, ask-invalid-input-interrupts | ask-the-user-a-question, check-a-form-and-its-answer |
| `unit/elicitation.test.ts` `the desk with elicitations` (3 tests) | deleted (T4) | usage counterparts | ask-default-name-changed, resume-drops-denial-reason, resume-does-not-claim, release-ignores-version | ask-the-user-a-question, approve-a-tool-call-later |
| `unit/entry-point.test.ts` | deleted | caught no fault and carried no criterion; the export list is guarded by the `api/` snapshot and by `check-usage` (26/26 used) | none | n/a |
| `unit/task-status.test.ts` "reads an end without output, an interrupted end and an ended record without its end" | merged (T4: internal copy deleted) | usage counterpart | none | report-a-run-as-a-task ("…records a run store may hold from another writer…") |

The five internal cases added at T3 for coverage went with `test/internal/` at T4; their behaviours are in usage tests (single interrupt event and expired answer: let-unanswered-requests-expire and answer-an-approval-request; expired resume and concurrent `resumeOptions`: let-unanswered-requests-expire and approve-a-tool-call-later; elicitation without asker, foreign actor, decline and accepted content: ask-the-user-a-question).

Criterion IDs: FR-H1 to FR-H6 moved from `test/acceptance/approvals.test.ts`, and FR-ASK4 from `test/acceptance/ask.test.ts`, to the usage tests named above; `check-criteria` stays green (M2 34/34, M4 33/33). No other document names the old test paths.

## Fault report

Baseline: 38 caught, 1 survived (answer-repeat-by-other-actor-ok). Final after T4 ([hitl.writer.json](hitl.writer.json)): 39 caught, 0 survived. Every fault caught in the baseline is caught in the final suite (FR-USE4).

- **Survivor newly caught.** answer-repeat-by-other-actor-ok: answer-an-approval-request (FR-H2) has a second reviewer send the same answer as the first, which must be a conflict.
- **Caught by a usage test.** All 39 faults are caught by at least one usage test. durable-release-restarted-run-not-interrupted and save-port-reused-for-second-run, caught only by acceptance tests at T3, are now caught by recover-a-run-after-a-crash (release at its version, one save port passed to two runs).
- **The challenger's 13 faults** ([hitl.challenge.md](hitl.challenge.md)): 13 caught. 12 are caught by a usage test; ch-durable-release-any-version is caught only by acceptance FR-LS4, because a stale `release` on a desk with `runs` writes under a stale version that any fencing `RunStore` (the contract requires it) refuses: only a store double that counts writes can see it.

No catalogue entry looked wrong.

## T5 minimality (FR-USE5)

The minimality report on main flagged 8 hitl tests with no fault alone, no export alone and no automatic reason. Decisions:

| Flagged test | Decision |
|---|---|
| `acceptance/durable-runs.test.ts` "keeps two ADR 0008 rules for direct desk users…" | regression named: its title now starts `Regression: M5 judge findings (52eb82d)` |
| answer-an-approval-request "given one request denied with a reason and one without…" | fault added: `min-denial-without-reason-gets-one` (guide, Failure cases; README, `desk.answer`), caught by this test alone |
| answer-an-approval-request "given two reviewers who click at the same time…" | fault added: `min-race-same-answer-conflicts` (guide, The problem; README, `desk.answer`), caught by this test alone |
| ask-the-user-a-question "given answers that do not fit their request…" | fault added: `min-approval-accepts-content` (README, `desk.answer`), caught by this test alone |
| ask-the-user-a-question "given askTool with its own name and description…" | fault added: `min-ask-description-without-secrets-warning` (README, Asking the user), caught by this test alone |
| record-approval-requests "given events already recorded, when they are recorded again…" | merged with the next one into "…recorded again before and after the run is claimed…", which alone catches record-saves-state-every-time |
| record-approval-requests "given a run already answered and claimed…, recorded again late…" | merged (above) |
| record-approval-requests "given a middleware that pauses the run before a model call…" | fault added: `min-model-interrupt-gets-tool-fields` (README, Purpose and `desk.record`), caught by this test alone |

Tests: 84 → 83 (64 usage, 19 acceptance). Catalogue (`scripts/faults/hitl.json`, 52 entries from main plus 5 `min-` faults): 57 caught, 0 survived ([hitl.final.json](hitl.final.json)); every fault caught in main's `hitl.final.json` is still caught. `bun scripts/minimality.ts docs/context/usage/hitl.final.json --out …` lists 83 tests and 0 without a reason.

## Defects found in `src/`

None.

## Judge findings

M10 judgment (`lugos-aj9.7`): **F3.** `approvals.ts:179`: the re-decision after a write conflict is a usage case already, answer-an-approval-request "given two reviewers who click at the same time…" (the same answer twice is `ok` twice, different answers give `ok` and `conflict`), and its fault `min-race-same-answer-conflicts` is caught by that test alone. What no test runs is the other side of line 179, `again.kind === 'write'`: a compare-and-set that fails while the stored record is still `pending`. Only `answer` changes a record's version under the `ApprovalStore` contract (README, `ApprovalStore`; contract suite FR-H7), so a conforming store never gives that; the README states no outcome for such a store, and asserting one would invent a guarantee. `requests.ts:83` (a tool call input that is not JSON) has no public witness: the core settles a tool call whose input is not JSON as `input_invalid` before any hook or approval is consulted, so no interrupt it emits carries one. `ask-tool.ts:63` (`answer === undefined`) has none either: the desk refuses an approved elicitation without `content` (`invalid`), the core throws `LugosConfigError` for one (core README, `Tool.elicitation`), and `ask` is a `read` tool, so it never becomes an unknown-outcome request that reruns without an answer. Both are defensive defaults; no fault added. **F8:** "a concurrent call" reworded to "a concurrent resumeOptions" in FR-H4's title, and FR-ASK4's title, over 400 characters, is now at most 300. `src/` unchanged. Report: [hitl.final.json](hitl.final.json), 57 of 57 caught, none lost.

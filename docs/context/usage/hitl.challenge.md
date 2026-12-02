# Challenge of the `@lugos/hitl` usage suite (M10, T4)

Challenger's report on the suite of branch `m10/hitl` at `072bc2d` (writer's commits `a1c6954`, `4c44dfc`, `6e5251d`, `072bc2d`). The challenger did not write the suite and changed no test, source or registry. Every command ran in the pinned images (Bun 1.4.5, Node 22.23.5), offline.

Main's `44883bc` ("Count the usage tests toward the Node coverage") is **not** merged into this branch yet. The coverage figures marked *with 44883bc* below were measured on a scratch copy of this branch with the diff `67d009e..44883bc` applied (infrastructure only: `vitest.config.ts`, `scripts/lib/aliases.ts`, the pack scripts; no hitl file).

## Replay of the catalogue

`bun scripts/faults.ts hitl` on the committed suite: **39 caught, 0 survived, 0 build errors.** Every fault caught in [hitl.baseline.json](hitl.baseline.json) is still caught (the baseline survivor `answer-repeat-by-other-actor-ok` is now caught by `answer an approval request > FR-H2`). G-1 holds for the catalogue. The writer's claim that 37 of the 39 faults have a usage-test catcher is true; the other two (`durable-release-restarted-run-not-interrupted`, `save-port-reused-for-second-run`) are caught only by `acceptance/durable-runs.test.ts`.

Other checks, all as the writer claims:

- `check-usage`: `@lugos/hitl .: 26/26 used, 0 excluded, 0 missing`; `exclusions.json` is empty, so no exclusion reason to judge.
- `check-criteria`: M2 34/34, M4 33/33, M5 33/33 (FR-H1 to FR-H6 and FR-ASK4 carried by usage tests).
- Test counts: 82 tests in 11 files before (re-run at `67d009e`), 144 in 20 files after (66 usage, 19 acceptance, 59 internal).
- `scripts/ci-local.sh test-node` on the branch: exit 0; hitl `src/` 100 % of lines, 99.34 % of branches (baseline's exactly).
- `tsc -p packages/hitl/tsconfig.test.json` and `biome ci packages/hitl docs/context/usage`: clean. The `@ts-expect-error` lines of the usage tests are type-checked.
- Imports: usage tests import only `@lugos/core`, `@lugos/hitl`, `@lugos/testing` and `vitest`. Given/When/Then titles throughout. No vendor or framework name in the README, the registry or the tests; *model call* and *tool call* used correctly; README links the usage tests (FR-USE8).
- G-2: the contract suites (FR-H7, FR-DU3, FR-H8, FR-RS2), the conformance suites (FR-ASK3, FR-TS1, FR-TS2) and the M2, M3 and M5 judge regressions are kept. The only deleted file, `unit/entry-point.test.ts`, caught no fault and carried no criterion or issue id.

## The challenger's faults

13 faults, none in the catalogue, each a README or guide promise a user meets through the public API. Planted with the runner (catalogue swapped in, then `git checkout scripts/faults/hitl.json`; tree clean afterwards). **13 caught, 0 survived** on the committed suite, but 6 are caught by no usage test and 1 only by an internal test:

| Id | File | Guarantee | Outcome | Caught by |
|---|---|---|---|---|
| ch-same-json-ignores-extra-keys | domain/requests.ts | A repeat is the same answer only if its edited input and content equal the stored ones | caught | **internal `sameJson` only** |
| ch-queue-unsorted | runtime/memory-store.ts | `queue` lists by creation time | caught | usage FR-H6, contract FR-H7/FR-DU3/FR-H8 |
| ch-queue-ignores-assignee | runtime/memory-store.ts | `queue` lists the assignee's requests only | caught | usage FR-H6, FR-ASK4, contracts |
| ch-resume-drops-elicitation-action | domain/requests.ts | A cancelled question resumes with MCP's `action` | caught | usage (cancel test), internal duplicate |
| ch-resume-drops-content | domain/requests.ts | The resumed `ask` gives the model `{ action: 'accept', content }` | caught | usage FR-ASK4, internal duplicate |
| ch-check-minimum-ignored | domain/elicitation.ts | Numbers within `minimum` | caught | usage (resume without the desk) |
| ch-check-date-format-refused | domain/elicitation.ts | `format: 'date'` is allowed | caught | acceptance FR-ASK3 only |
| ch-check-multi-anyof-refused | domain/elicitation.ts | A multi-select may use `items.anyOf` | caught | acceptance FR-ASK3 only |
| ch-elicitation-assignees-merged | domain/requests.ts | An elicitation is assigned to `[asker]` alone | caught | usage FR-ASK4 |
| ch-run-status-error-dropped | domain/task-status.ts | `runStatus` gives `failed` with the run's `run.error` | caught | acceptance FR-TS3 only |
| ch-durable-run-agent-from-approval-store | runtime/approvals.ts | On a desk with `runs`, `runAgent` reads the run record | caught | acceptance FR-DU1 only |
| ch-durable-resume-other-agent | runtime/approvals.ts | On a desk with `runs`, another agent reads `missing` | caught | acceptance "keeps two ADR 0008 rules…" only |
| ch-durable-release-any-version | runtime/approvals.ts | On a desk with `runs`, `release` acts only at the claimed version | caught | acceptance FR-LS4 only |

## Minimality experiment (FR-USE5)

On the scratch copy *with 44883bc*, the same tests, Node 22, coverage of `packages/hitl/src`:

| Suite | Tests | Lines | Branches | Catalogue faults caught |
|---|---|---|---|---|
| all (as committed) | 144 | 100 % | 99.34 % | 39/39 |
| usage + acceptance (no `test/internal/`) | 85 | 99.69 % | 98.68 % | 39/39 |
| usage only | 66 | 97.59 % | 93.23 % | not run |

Without `test/internal/`, the only lines or branches lost are `requests.ts:83` (a tool call input that is not JSON, kept as text: the core never emits it), the store-race branch `approvals.ts:179` (reachable only through a store double) and the `answer === undefined` branch of `ask-tool.ts:63`. Thresholds are 90 % and 85 %.

## Findings

**C1 — blocking (FR-USE5).** `test/internal/` (59 tests, 3 files) catches no catalogue fault alone, covers no export (it imports `src/`), and with 44883bc its stated reason is void: the suite without it is at 99.69 % of lines and 98.68 % of branches, and still catches 39/39. "Node coverage" is not an FR-USE5 reason in any case (criterion, regression or contract case). Most cases are near-literal copies of usage tests: the 31 `checkElicitation` rows (`internal/elicitation.test.ts:38-82` against `usage/check-a-form-and-its-answer.test.ts:59-110`), the cancel/denied loop (`internal/elicitation.test.ts:194-214` against `usage/ask-the-user-a-question.test.ts:167-193`), release (`:216-236` against `usage/approve-a-tool-call-later.test.ts:333-361`), the answer race, edited input and denial cases of `internal/approvals.test.ts:93-141` against `usage/answer-an-approval-request.test.ts:109-176`, and `internal/task-status.test.ts` against `usage/report-a-run-as-a-task.test.ts:355-388`. The three G-2 regressions the registry places there (agent check, foreign record, `runAgent`) already have usage counterparts that catch the same faults (`approve-a-tool-call-later.test.ts:299-331` and `:387-435`). **Expected:** merge main (44883bc), delete `test/internal/`, prune the helpers of `test/support/runs.ts` that only it used, fix C2 first, and keep at most one internal case with a recorded reason if the writer wants the store-race branch (`approvals.ts:179`) covered. Rewrite the registry's "Why the internal tests stay" paragraph, the decision column of the `unit/*` rows ("kept (internal) … Node coverage") and the test counts; re-run the catalogue and `test-node`.

**C2 — should-fix.** `ch-same-json-ignores-extra-keys` (an answer whose content or edited input has an extra key is taken as a repeat, `ok`, instead of a `conflict`) is caught only by `internal/approvals.test.ts:289-297`, which tests a function that is not exported. The README promises it (`desk.answer`: "the same record for a repeated answer (same actor, answer, edited input, content and action), conflict for a different answer"). The usage tests check only the other direction (`{ edition: 3 }` after `{ edition: 2, note: 'ok' }`, `ask-the-user-a-question.test.ts:122-124`). **Expected:** one usage assertion, for example in `answer-an-approval-request.test.ts:120-126`, an edit with an extra key (`{ to: 'ACME', amount: 90, memo: 'x' }`) after `edit` must be `conflict`; then the `sameJson` test can go with C1.

**C3 — should-fix.** User tasks the README documents for durable desks have no usage test; 5 faults (2 catalogue, 3 of the challenger's) and the `run.error` status are caught only by acceptance tests: `release` on a desk with `runs` (`durable-release-restarted-run-not-interrupted`, `ch-durable-release-any-version`), the agent check and `runAgent` on such a desk (`ch-durable-resume-other-agent`, `ch-durable-run-agent-from-approval-store`), and a run that failed with `run.error` read by `runStatus` (`ch-run-status-error-dropped`; `report-a-run-as-a-task.test.ts:331-334` builds that `RunStatus` by hand instead). **Expected:** in `recover-a-run-after-a-crash.test.ts`, one test "given a durable resume that could not start, when it is released at its version, then …" that also checks the agent check and `runAgent` on the durable desk; in `report-a-run-as-a-task.test.ts`, one durable run whose model fails, read through `runStatus` to `failed` / `completed` / `TASK_STATE_FAILED`.

**C4 — should-fix.** Four tests are type-only programs that catch no fault and exist so that `check-usage` counts type exports: `answer-an-approval-request.test.ts:178-188` (returns `outcome.record` under `@ts-expect-error` and asserts it is `undefined`), `approve-a-tool-call-later.test.ts:437-461`, `recover-a-run-after-a-crash.test.ts:195-207`, `survive-a-process-restart.test.ts:494-502`. A newcomer cannot copy them as programs; they teach by code that must not compile. **Expected:** annotate the real values in the behavioural tests (`const options: RecordOptions = …` passed to `record`, `const outcome: AnswerOutcome = await desk.answer(…)`, `const readiness: DurableReadiness = await desk.resumeOptions(…)`, `const saved: MemoryApprovalStoreJSON = store.toJSON()` in the restart helper, `DeskOptions` for the desk), then delete the four tests; `check-usage` must stay 26/26.

**C5 — nit.** `report-a-run-as-a-task.test.ts:307-310` forges a running run by calling `port.save({ point: 'created', state: { ...record.state, runId: 'run-9' } })` by hand. An application never drives a `SavePort` itself. **Expected:** produce the live lease the way `recover-a-run-after-a-crash.test.ts:77-83` does (a durable run whose tool never returns) and read its status before and at the lease's expiry.

**C6 — nit.** `check-a-form-and-its-answer.test.ts:18` says "a form with one property of each kind MCP allows", but the form has no `enum` single-select (with `enumNames`), no `items.anyOf` multi-select and no string `format`; `ch-check-date-format-refused` and `ch-check-multi-anyof-refused` are caught only by acceptance FR-ASK3. **Expected:** add those three kinds to `profile` and to the valid answer at `:62`.

**C7 — nit.** `ask-the-user-a-question.test.ts:88-165` is the former acceptance FR-ASK4 moved almost verbatim: four runs in one test under a title of about 600 characters. It reads as a criterion check rather than a program for one task. **Expected:** keep the FR-ASK4 title (it carries the criterion) but shorten the then clause to what a reader needs, or split the forbidden and invalid parts into their own titled tests that also carry FR-ASK4.

**C8 — nit.** `recover-a-run-after-a-crash.test.ts:80-81` waits one `setImmediate` for the hanging tool to start: it passes on Bun and Node 22 but couples the test to the scheduler. **Expected:** let `execute` resolve a `started` promise that the test awaits.

**Note for the coordinator (out of the writer's scope).** The fault runner lists each failing test twice in `failures` (for example "4 failing test(s)" for the 2 tests of `check-integer-accepts-fraction` in this run); the counts in the reports are therefore doubled.

## The challenger's catalogue

```json
[
  {
    "id": "ch-same-json-ignores-extra-keys",
    "file": "packages/hitl/src/domain/requests.ts",
    "find": "    keys.length === Object.keys(b).length &&\n",
    "replace": "",
    "guarantee": "A repeated answer is the same answer only when its edited input and content equal the stored ones; an answer with extra content keys is a conflict (README, desk.answer)."
  },
  {
    "id": "ch-queue-unsorted",
    "file": "packages/hitl/src/runtime/memory-store.ts",
    "find": "        .sort((a, b) => a.createdAt - b.createdAt)\n",
    "replace": "",
    "guarantee": "queue lists the assignee's pending requests by creation time (README, desk.queue)."
  },
  {
    "id": "ch-queue-ignores-assignee",
    "file": "packages/hitl/src/runtime/memory-store.ts",
    "find": "assignee === undefined || record.assignees.includes(assignee)",
    "replace": "true",
    "guarantee": "queue lists only the requests of the given assignee."
  },
  {
    "id": "ch-resume-drops-elicitation-action",
    "file": "packages/hitl/src/domain/requests.ts",
    "find": "        ...((record?.action === 'decline' || record?.action === 'cancel') && {\n          action: record.action,\n        }),\n",
    "replace": "",
    "guarantee": "A declined or cancelled question resumes as denied with MCP's action (README, desk.answer)."
  },
  {
    "id": "ch-resume-drops-content",
    "file": "packages/hitl/src/domain/requests.ts",
    "find": "...(record.content !== undefined && { content: record.content }),",
    "replace": "...(record.content !== undefined && {}),",
    "guarantee": "The resumed ask tool call gives the model { action: 'accept', content } (README, askTool)."
  },
  {
    "id": "ch-check-minimum-ignored",
    "file": "packages/hitl/src/domain/elicitation.ts",
    "find": "within(value, schema.minimum, schema.maximum)",
    "replace": "within(value, undefined, schema.maximum)",
    "guarantee": "checkElicitation keeps numbers within minimum and maximum."
  },
  {
    "id": "ch-check-date-format-refused",
    "file": "packages/hitl/src/domain/elicitation.ts",
    "find": "const FORMATS: readonly JsonValue[] = ['email', 'uri', 'date', 'date-time']",
    "replace": "const FORMATS: readonly JsonValue[] = ['email', 'uri', 'date-time']",
    "guarantee": "A string property may have format email, uri, date or date-time (README, askTool)."
  },
  {
    "id": "ch-check-multi-anyof-refused",
    "file": "packages/hitl/src/domain/elicitation.ts",
    "find": "if ('anyOf' in items) return Object.keys(items).length === 1 ? titled(items.anyOf) : undefined",
    "replace": "if ('anyOf' in items) return undefined",
    "guarantee": "A multi-select property may list its choices with items.anyOf (README, askTool)."
  },
  {
    "id": "ch-elicitation-assignees-merged",
    "file": "packages/hitl/src/domain/requests.ts",
    "find": "      owners = [asker]\n",
    "replace": "      owners = [...assignees, asker]\n",
    "guarantee": "An elicitation request is stored with assignees: [asker], whatever assignees says (README, desk.record)."
  },
  {
    "id": "ch-run-status-error-dropped",
    "file": "packages/hitl/src/domain/task-status.ts",
    "find": "if ('error' in end) return { kind: 'failed', error: end.error }",
    "replace": "if ('error' in end) return { kind: 'failed', error: ENDLESS }",
    "guarantee": "runStatus gives { kind: 'failed', error } with the run.error of the run (README, runStatus)."
  },
  {
    "id": "ch-durable-run-agent-from-approval-store",
    "file": "packages/hitl/src/runtime/approvals.ts",
    "find": "const run = runs ? await runs.store.load(runId) : await store.loadRun(runId)",
    "replace": "const run = await store.loadRun(runId)",
    "guarantee": "On a desk with runs, runAgent reads the agent name from the run record (README, desk.runAgent)."
  },
  {
    "id": "ch-durable-resume-other-agent",
    "file": "packages/hitl/src/runtime/approvals.ts",
    "find": "      if (record === undefined || !resumableBy(record.state, options.agent)) {",
    "replace": "      if (record === undefined) {",
    "guarantee": "On a desk with runs, resumeOptions with agent reads another agent's run as missing (README, desk.resumeOptions)."
  },
  {
    "id": "ch-durable-release-any-version",
    "file": "packages/hitl/src/runtime/approvals.ts",
    "find": "if (record?.lease === undefined || record.version !== version) return",
    "replace": "if (record?.lease === undefined) return",
    "guarantee": "On a desk with runs, release gives up the lease only when the record still holds it at version (README, desk.release)."
  }
]
```

## Answer

The writer's single round, on the branch after merging main (`44883bc`, merge `c28afc2`); the tests are in `407c500`. Final suite: 84 tests in 17 files (65 usage, 19 acceptance, no internal). Catalogue: 39/39 caught, each by at least one usage test. The challenger's 13 faults: 13/13 caught, 12 by a usage test.

- **C1 — fixed (`407c500`).** `test/internal/` is deleted, after C2. Node 22 coverage of `packages/hitl/src`: 99.69 % of lines and 98.68 % of branches for the whole suite, 98.79 % and 96.06 % for the usage tests alone. No internal case is kept: the store-race branch (`approvals.ts:179`) carries no fault, criterion or regression. `support/runs.ts` has no helper left that only the internal tests used. The registry's coverage paragraph, the `unit/*` rows and the counts are rewritten.
- **C2 — fixed (`407c500`).** answer-an-approval-request, the edited-input test: an edit that only adds a field (`memo`) is a `conflict`, and so is an approval without the edit. It catches ch-same-json-ignores-extra-keys.
- **C3 — fixed (`407c500`).**
  - recover-a-run-after-a-crash, "…released at its version…" covers `runAgent` and the agent check on a durable desk, a stale `release` (still `claimed`), and a `release` at the claimed version, after which the run reads `interrupted` and is claimed again. It catches durable-release-restarted-run-not-interrupted, ch-durable-resume-other-agent and ch-durable-run-agent-from-approval-store.
  - "…one save port passed to two runs…": the second run ends with `run.error` `lease_lost`. It catches save-port-reused-for-second-run.
  - report-a-run-as-a-task reads a durable run whose model fails as `failed` with the `run.error`'s error, `completed` and `TASK_STATE_FAILED`. It catches ch-run-status-error-dropped.
  - **Rejected in part:** ch-durable-release-any-version stays caught by FR-LS4 only. A stale `release` writes under a stale version, which `memoryRunStore` and every store passing `runStoreContract` refuse, so the user sees no difference. Only the count of store writes shows it, and that takes a store double.
- **C4 — fixed (`407c500`).** The four type-only tests are deleted. The type exports annotate real values instead:
  - `AnswerOutcome` on the first answer of FR-H2;
  - `DeskOptions`, `ApprovalDesk`, `RecordOptions`, `AnswerInput` and `ResumeReadiness` in FR-H4;
  - `MemoryApprovalStoreJSON` in the restart helper;
  - `DurableDesk` and `DurableReadiness` in the crash test.

  `check-usage` still reports 26/26.
- **C5 — fixed (`407c500`).** The running and stranded statuses now come from a durable run whose `read` tool never returns. The test reads it before and at the lease's `expiresAt`, taken from the record.
- **C6 — fixed (`407c500`).** `profile` gains `format: 'date'`, an `enum` with `enumNames`, and an `items.anyOf` multi-select, all in the valid answer. A "below its minimum" row is added. It catches ch-check-date-format-refused and ch-check-multi-anyof-refused.
- **C7 — fixed (`407c500`).** The FR-ASK4 title is shortened to the then clause a reader needs. The program stays one test because its four runs share the desk.
- **C8 — fixed (`407c500`).** The payment tool resolves a `started` promise that the test awaits; no `setImmediate`.
- **Note on the doubled failure counts:** left to the coordinator (the runner is in `scripts/`).

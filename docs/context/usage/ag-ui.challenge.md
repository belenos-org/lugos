# Challenge of the `@lugos/ag-ui` usage suite (M10, T4)

Challenger for task lugos-aj9.4. Candidate: branch `m10/ag-ui` at `550f631` (writer commits `b949766..550f631`). Every command ran in the pinned images, with `--network=none`.

## Summary

- **Replay (G-1, FR-USE4):** 43/43 caught, the same failing tests per fault as `ag-ui.writer.json`. No fault caught in the baseline survives. G-1 holds.
- **Challenger faults:** 13 planted, 11 caught, 2 survived (`c-stale-reply-across-steps`, `c-resume-response-rebuilt`). Two more are caught **only** by an acceptance test that the usage suite duplicates (`c-not-json-body-rejects` by FR-AG7, `c-start-response-rebuilt` by FR-AG8).
- **Minimality:** FR-AG5 is a strict duplicate of a usage test. FR-AG7, FR-AG8 and FR-AG9 duplicate usage tests except for one gap each. None of these four criteria asks for the official client or the schema check, so each ID can move to a usage test and the acceptance test can be deleted. The other ten acceptance tests are kept only because their criteria ask for the official client and the schema check (C7).
- **Findings:** 0 blocking, 7 should-fix, 4 nits.

## Replay of the catalogue

`bun scripts/faults.ts ag-ui --out <scratchpad>/ag-ui.challenge-faults.json` on `550f631`: `43 fault(s): 43 caught, 0 survived, 0 build error(s), 0 error(s)`. For every fault, the set of failing tests equals the set in `ag-ui.writer.json`. The four baseline survivors (`input-accepts-unknown-resume-status`, `input-accepts-missing-interrupt-id`, `discarded-missing-on-after-model-deny`, `discarded-on-any-hook`) are caught, each by a usage test. Every one of the 43 faults is caught by at least one usage test, so no catalogue fault depends on an acceptance test.

Other checks, all green: `bun test packages/ag-ui/test` reports 44 pass in 17 files (the registry says 17 files and 44 tests), and the old suite at `67d009e` counts 28 tests (registry: 28). `check-criteria` exits 0, and FR-AG1 to FR-AG10, FR-TC7, FR-HT3, FR-DU4 and FR-ASK5 are each still carried. `check-usage` reports `@lugos/ag-ui .: 18/18 used, 0 excluded, 0 missing`. The Node 22 coverage run passes (168 files, 818 tests), with `ag-ui/src/domain` at 97.32 % lines and 91.96 % branches and `ag-ui/src/runtime` at 93.25 % lines and 92.45 % branches, as the registry says. The deleted unit tests carry no issue id (`lugos-…`) and no regression marker, so G-2 holds: no contract suite, conformance suite or `denyNetwork` was touched. The README links `test/usage/` (FR-USE8). Usage tests import only `@lugos/ag-ui`, `@lugos/core`, `@lugos/testing` and `vitest`. No vendor or framework name appears in the public text (the README's mention of `@lugos/elysia` names lugos's own package). The glossary words are respected.

## Challenger faults

Run as a temporary `scripts/faults/ag-ui.json`. The original file was restored afterwards (`cmp` identical, `git status` clean). The JSON is at the end of this file.

| Id | File (`src/`) | Guarantee | Outcome | Caught by |
|---|---|---|---|---|
| `c-not-json-body-rejects` | `runtime/handler.ts` | A body that is not JSON gets 400 (README, Requests and responses; guide, Failure cases) | caught | FR-AG7 |
| `c-activity-replace-dropped` | `domain/mapping.ts` | An activity's `replace` reaches its ACTIVITY_SNAPSHOT (README, The handler's options, activities) | caught | FR-AG4; FR-AG6; `showing tool results as activities` |
| `c-body-cancel-does-not-abort` | `runtime/handler.ts` | A new run stops when the reader cancels the response body (README, Requests and responses) | caught | FR-AG10; `stopping a run when the client leaves` |
| `c-empty-resume-list-is-a-resume` | `runtime/handler.ts` | A body with an empty resume list starts a new run (registry, merged unit test) | caught | `serving an agent to an AG-UI client` |
| `c-codeless-error-leaks-message` | `domain/mapping.ts` | run.error messages are never sent (README, What reaches the browser; mapping table) | caught | `mapping run events with aguiEvents` |
| `c-events-after-terminal` | `domain/mapping.ts` | Nothing follows RUN_ERROR or RUN_FINISHED (README, The mapping, run.error) | caught | FR-AG2; `mapping run events with aguiEvents` |
| `c-stale-reply-across-steps` | `domain/mapping.ts` | lugos.discarded names only the reply afterModel guided or denied (README, The mapping, decision) | survived | — |
| `c-resume-conversation-store-dropped` | `runtime/handler.ts` | A resume runs with conversation: { store } and appends to its run's conversation (README, Conversations) | caught | `keeping a conversation across runs` |
| `c-elicitation-message-is-request-reason` | `domain/mapping.ts` | An elicitation interrupt's message is the elicitation's message (README, The mapping) | caught | FR-ASK5; `asking the user to fill a form` |
| `c-pending-lugos-run-id-dropped` | `runtime/handler.ts` | A pending result's RUN_STARTED carries runId as metadata.lugos.runId (README, The handler's options, resume) | caught | FR-AG10; `resuming a run from the answers of a client` |
| `c-start-response-rebuilt` | `runtime/handler.ts` | A Response that start returns is sent as is (README, start; FR-AG8) | caught | FR-AG8 |
| `c-resume-response-rebuilt` | `runtime/handler.ts` | A Response that resume returns is sent as is (README, resume; guide, Your own statuses) | survived | — |
| `c-unrecorded-lugos-run-id-lost` | `runtime/handler.ts` | An unrecorded resume's RUN_STARTED carries runId as metadata.lugos.runId (README, Durable runs) | caught | FR-DU4; `serving a durable run` |

## Overlap of acceptance and usage tests

This table pools the 56 faults (the catalogue and the challenger's). For each acceptance test, it gives the faults it catches, the usage test that shares most of them, and the faults that only the acceptance test catches.

| Acceptance test | Faults | Closest usage test (shared) | Caught only here | Does its criterion ask for the official client or the schema? |
|---|---|---|---|---|
| FR-AG1 | 9 | `serving an agent…`, test 1 (5) | — | yes |
| FR-AG2 | 9 | `mapping run events…`, test 2 (4) | — | yes ("the client completes each stream") |
| FR-AG3 | 6 | `mapping run events…`, test 1 (4) | — | yes |
| FR-AG4 | 10 | `recording approval requests`, test 1 (7) | — | yes |
| FR-AG5 | 7 | `recording approval requests`, test 2 (**7/7**) | — | **no** |
| FR-AG6 | 6 | `showing tool results…` (3) | — | yes |
| FR-AG7 | 4 | `serving an agent…`, test 2 (1) | `c-not-json-body-rejects` | **no** |
| FR-AG8 | 1 | — | `c-start-response-rebuilt` | **no** |
| FR-AG9 | 3 | — (generic faults only) | — | **no** (the test uses the client, but the criterion does not ask for it) |
| FR-AG10 | 11 | `resuming a run…`, test 3 (6) | — | yes |
| FR-ASK5 | 8 | `asking the user to fill a form` (7) | — | yes |
| FR-DU4 | 11 | `serving a durable run`, test 2 (5) | — | yes |
| FR-TC7, FR-HT3 | 4, 5 | none: no usage test shows `endOn` or held text | — | yes |

Four usage or unit tests catch none of the 56 faults. `unit/entry-point` and `unit/client-helper` are kept with a recorded reason. `decide-in-start…`, test 3, is a type-only test (`expectTypeOf`), which is legitimate. `serve-a-durable-run`, test 1, is covered in C10.

## Findings

### C1 — should-fix: FR-AG5 is a strict duplicate of `recording approval requests`, test 2

Evidence: `acceptance/handler.test.ts:197` (FR-AG5) and `usage/record-approval-requests.test.ts:156` have the same scenario: an interrupted run with an activity per interrupt, served without an `interrupts` hook and then with a hook that rejects. They assert the same then-clause: `RUN_ERROR` with `interrupt_not_recorded`, no interrupt outcome and no `ACTIVITY_SNAPSHOT`. They catch the same 7 faults (7/7). The FR-AG5 criterion (plan.md, M3) does not ask for the official client or the schema check. The only reason left for keeping it is the criterion ID, and the coordinator has ruled that coverage is not a reason. The ID can move to the usage test, since `check-criteria` scans `test/usage/`.

Expected change: rename the usage test to `FR-AG5: given an interrupts hook that fails, or no interrupts hook at all, …` (it stays a readable Given/When/Then title), then delete the FR-AG5 acceptance test. Record this in the registry.

### C2 — should-fix: no usage test sends a body that is not JSON; FR-AG7 alone catches it and otherwise duplicates usage tests

Evidence: `c-not-json-body-rejects` (the handler drops `.catch(() => undefined)`, so a non-JSON body makes the handler reject instead of answering 400) is caught **only** by FR-AG7. Yet the README ("Requests and responses": "A body that is not JSON … gets 400") and the guide ("Failure cases", `post('not json', …)`) both promise this behaviour. The `invalid` list at `usage/serve-an-agent-to-an-ag-ui-client.test.ts:139-147` holds no string body, and no body without `messages`, although its `post` helper already accepts strings (line 60). The rest of FR-AG7 (`acceptance/handler.test.ts:282`) is already covered by three usage tests: invalid bodies (serve test 2), a missing `resume` hook (`resume…:298`) and no input (`decide…:90`). FR-AG7 does not ask for the official client.

Expected change: add `'{"threadId": "thread-1",'` and a body without `messages` to the `invalid` list. Optionally, fold FR-AG7's other two cases (no resume hook, no input) into the same test, rename it `FR-AG7: …`, and delete the acceptance test.

### C3 — should-fix: "a `Response` from `start` is sent as is" has no usage test; FR-AG8 alone catches it and otherwise duplicates usage tests

Evidence: `c-start-response-rebuilt` (the handler rebuilds the hook's `Response` from its status alone, dropping its headers and body, for example `Retry-After` on a 429) is caught **only** by FR-AG8 (`expect(response).toBe(tooMany)`). `usage/decide-in-start-who-runs-what.test.ts:87` checks only `.status === 401`. FR-AG8's other half (a throwing `start` gets a generic 500 without the sentinel) duplicates `decide…:90-106`. FR-AG8 catches no catalogue fault, and its criterion does not ask for the official client.

Expected change: in `decide…`, make `start` return a refusal that carries a header or a body (for example a 429 with `Retry-After`, or a 401 with `WWW-Authenticate`), and assert that the client receives exactly that `Response` (`toBe`) or its header. Then carry FR-AG8 on test 2 (merging the 429 case into it) and delete the acceptance test.

### C4 — should-fix: "a `Response` from `resume` is sent as is" is not tested anywhere (challenger fault survived)

Evidence: `c-resume-response-rebuilt` survived the whole suite. The README ("`resume` … or a `Response`") and the guide ("Your own statuses": 403, 409 when `resumeOptions` reports the run `claimed`) promise it. `usage/resume-a-run-from-the-clients-answers.test.ts:155` checks only `.status === 404`.

Expected change: in that test, make the resume hook's refusal carry a body or header that a page reads (for example 409 with the text `claimed`), and assert that the client receives it unchanged.

### C5 — should-fix: `lugos.discarded` can name a previous step's message (challenger fault survived)

Evidence: `c-stale-reply-across-steps` (`step.started` no longer forgets the previous reply) survived the whole suite. The user-visible effect follows from `mapping.ts:199-227`: in a run whose step 1 streams text and a tool call, if step 2's reply streams no text and `afterModel` denies it, the client is told to strike out step 1's message, which was accepted. The same bug makes a text-less tool call in step 2 report step 1's message as its `parentMessageId`. The README's mapping table limits `lugos.discarded` to "a reply that streamed text". `usage/map-run-events-with-agui-events.test.ts:164` covers only single-step denials.

Expected change: in that test, add a two-step run: step 1 streams text and calls a tool, then step 2's tool-only reply is denied by `afterModel`. Assert that no `lugos.discarded` names step 1's message.

### C6 — should-fix: FR-AG9 duplicates `deciding in start who runs what`, test 1, minus two sentinels

Evidence: FR-AG9 (`acceptance/handler.test.ts:331`) checks that client `tools`, `context` and `state` reach no model request, that the client's `system` and `developer` messages reach only user parts, and that the request tools are the agent's own. `usage/decide-in-start-who-runs-what.test.ts:39-88` already checks the tools and the state (`CLIENT-TOOL`, `CLIENT-STATE`), but not `context`, the `system`/`developer` messages, or the exact tool list. FR-AG9 catches only 3 faults, all generic ones that other tests also catch, and its criterion does not ask for the official client. The security promise ("The input `start` returns becomes a user message, never system content") belongs in the usage documentation: it is what an application author must know.

Expected change: extend `decide…` test 1 (or add a short test 4) with a `context` entry, a `system` and a `developer` message holding a sentinel, and a `start` that forwards `JSON.stringify(body.messages)`. Assert what FR-AG9 asserts, rename the test `FR-AG9: …`, and delete the acceptance test.

### C7 — nit (design proposal for the coordinator): the stream criteria could move to usage tests that read through the official client

Evidence: the ten remaining acceptance tests (FR-AG1 to FR-AG4, FR-AG6, FR-AG10, FR-ASK5, FR-DU4, FR-TC7, FR-HT3) catch no fault that a usage test misses (see the table). They are kept because their criteria say "each event passes the schema" and "the client completes". FR-ASK5 shares 7 of its 8 faults with `ask-the-user-to-fill-a-form`, and FR-AG4 shares 7 of 10 with `recording approval requests`. `@ag-ui/client` is a root devDependency and a third-party import, so `check-usage` allows it, like `zod`. Reading the stream through `HttpAgent` with a `fetch` option that calls the handler is also what a browser application does. Usage tests written that way would carry the conformance check themselves, and the IDs could move into them.

Expected change: none required for T4. If the coordinator wants the suite at its minimum, decide whether usage tests may use `@ag-ui/client`. First check that the `pack` stage installs it next to the archives (FR-USE6). The writer's current choice, keeping these ten tests because of their criteria, is valid under FR-USE5. Separately, the registry's reason "its `src/` import gives the Node coverage of `src/`" (`docs/context/usage/ag-ui.md:32-34, 72`) will no longer hold once usage tests count toward coverage, so remove it from the reasons.

### C8 — should-fix: the copyable resume hook approves a cancelled answer

Evidence: `usage/resume-a-run-from-the-clients-answers.test.ts:120-127` reads `entry.interruptId` but never `entry.status` or `entry.payload`, and returns `{ answer: 'approved' }` whatever the page sent. A reader who copies this hook, the file's nominal program, runs the `write` tool when the user pressed *cancel*. The guide maps `cancelled` to denied (`docs/guides/ag-ui.md:58-61`, 217). The same pattern appears at lines 171 and 264, in `keep-a-conversation-across-runs.test.ts:166` and in `stop-a-run-when-the-client-leaves.test.ts:143`, where it does less harm because those tests are about other things.

Expected change: in test 1, map the entry as the guide does: `cancelled` becomes `{ answer: 'denied', reason: 'cancelled' }`, and `resolved` reads `payload.answer`. Add one cancelled answer and assert that the tool did not run and the model received the denial. This is also the error a user meets most on this task (packages/AGENTS.md: "shows the nominal case and the error a user meets most").

### C9 — nit: the title of `mapping run events…`, test 5, says more than the test does

Evidence: `usage/map-run-events-with-agui-events.test.ts:214`. The title says "a run that paused on an approval and on a beforeModel interrupt", but the test maps two separate runs. Its claim "never the run state" is checked only through an instructions sentinel.

Expected change: retitle the test to "given the stored events of a run paused on an approval, and of another paused by beforeModel, …", and keep the assertions.

### C10 — nit: `serving a durable run`, test 1, catches none of the 56 faults

Evidence: `usage/serve-a-durable-run.test.ts:55`. FR-DU4 asserts the same guarantee: the record is created before `RUN_STARTED`. The catalogue has no fault for a durable port that `start` returns and that is dropped or used too late, so the test's guarantee is unmeasured.

Expected change: add such a fault to `scripts/faults/ag-ui.json` (for example, `durable` dropped from `extras(started)` for new runs only) and confirm that this test catches it. If it does not, the test only shows the option, and the registry should say so.

### C11 — nit: tool-only answer mode and held text have no usage test

Evidence: the registry says so on purpose (`ag-ui.md`, line after "Export coverage"). Yet the README section "What reaches the browser" presents both as things an AG-UI application author must know: render `RUN_FINISHED.result`, never `TOOL_CALL_ARGS`. A newcomer who learns from `test/usage/` alone (FR-USE7) never meets them.

Expected change: optional. If C7 is accepted, FR-TC7 and FR-HT3 become one usage test, "keep reply text from the browser". Otherwise, add one line in the registry explaining why the cold reader of T6 should not be expected to know these options.

## Process note: worktree relabelling (environment hazard, not a finding on the suite)

The first replay failed with `EACCES` while restoring `packages/ag-ui/src/domain/framing.ts`, and left the fault `sse-frame-missing-blank-line` planted. I restored the file with `git checkout`. The cause was another agent's container that ran `podman run … -v /home/…/lugos:/app:Z` on the **main checkout** at the same time. `:Z` relabels `.claude/worktrees/*` recursively, so containers running in a worktree lose access to it mid-run. All later runs used `--security-opt label=disable` without `:Z`. The shared scratchpad has a second hazard: another challenger overwrote a file named `challenger-report.json` there, so use names prefixed with the package. A fault run that is interrupted this way can leave a fault planted in `src/`: other worktrees should check `git status` after their runs.

## Challenger fault catalogue

```json
[
  {
    "id": "c-not-json-body-rejects",
    "file": "packages/ag-ui/src/runtime/handler.ts",
    "find": "await request.json().catch(() => undefined)",
    "replace": "await request.json()",
    "guarantee": "A body that is not JSON gets 400 (README, Requests and responses; guide, Failure cases)"
  },
  {
    "id": "c-activity-replace-dropped",
    "file": "packages/ag-ui/src/domain/mapping.ts",
    "find": "...(replace === undefined ? {} : { replace }),",
    "replace": "",
    "guarantee": "An activity's `replace` reaches its ACTIVITY_SNAPSHOT (README, The handler's options, activities)"
  },
  {
    "id": "c-body-cancel-does-not-abort",
    "file": "packages/ag-ui/src/runtime/handler.ts",
    "find": "resume === null ? () => cancelled.abort() : () => {}",
    "replace": "() => {}",
    "guarantee": "A new run stops when the reader cancels the response body (README, Requests and responses)"
  },
  {
    "id": "c-empty-resume-list-is-a-resume",
    "file": "packages/ag-ui/src/runtime/handler.ts",
    "find": "body.resume !== undefined && body.resume.length > 0 ? options.resume : null",
    "replace": "body.resume !== undefined ? options.resume : null",
    "guarantee": "A body with an empty resume list starts a new run (registry, merged unit test)"
  },
  {
    "id": "c-codeless-error-leaks-message",
    "file": "packages/ag-ui/src/domain/mapping.ts",
    "find": "? { message: 'The run failed.' }",
    "replace": "? { message: error.message }",
    "guarantee": "run.error messages are never sent (README, What reaches the browser; mapping table)"
  },
  {
    "id": "c-events-after-terminal",
    "file": "packages/ag-ui/src/domain/mapping.ts",
    "find": "if (state.ended) return { state, events: [] }",
    "replace": "if (state.ended && event.type === 'run.started') return { state, events: [] }",
    "guarantee": "Nothing follows RUN_ERROR or RUN_FINISHED (README, The mapping, run.error)"
  },
  {
    "id": "c-stale-reply-across-steps",
    "file": "packages/ag-ui/src/domain/mapping.ts",
    "find": "const { reply: _discarded, ...rest } = state",
    "replace": "const { ...rest } = state",
    "guarantee": "lugos.discarded names only the reply afterModel guided or denied (README, The mapping, decision)"
  },
  {
    "id": "c-resume-conversation-store-dropped",
    "file": "packages/ag-ui/src/runtime/handler.ts",
    "find": "const conversation = store ? { conversation: { store } } : {}",
    "replace": "const conversation = {}",
    "guarantee": "A resume runs with conversation: { store } and appends to its run's conversation (README, Conversations)"
  },
  {
    "id": "c-elicitation-message-is-request-reason",
    "file": "packages/ag-ui/src/domain/mapping.ts",
    "find": "message: elicitation?.message ?? request.reason,",
    "replace": "message: request.reason,",
    "guarantee": "An elicitation interrupt's message is the elicitation's message (README, The mapping)"
  },
  {
    "id": "c-pending-lugos-run-id-dropped",
    "file": "packages/ag-ui/src/runtime/handler.ts",
    "find": "pendingEvents(body, resumed.pending, resumed.runId)",
    "replace": "pendingEvents(body, resumed.pending)",
    "guarantee": "A pending result's RUN_STARTED carries runId as metadata.lugos.runId (README, The handler's options, resume)"
  },
  {
    "id": "c-start-response-rebuilt",
    "file": "packages/ag-ui/src/runtime/handler.ts",
    "find": "if (started instanceof Response) return started",
    "replace": "if (started instanceof Response) return refusal(started.status, '')",
    "guarantee": "A Response that start returns is sent as is (README, start; FR-AG8)"
  },
  {
    "id": "c-resume-response-rebuilt",
    "file": "packages/ag-ui/src/runtime/handler.ts",
    "find": "if (resumed instanceof Response) return resumed",
    "replace": "if (resumed instanceof Response) return refusal(resumed.status, '')",
    "guarantee": "A Response that resume returns is sent as is (README, resume; guide, Your own statuses)"
  },
  {
    "id": "c-unrecorded-lugos-run-id-lost",
    "file": "packages/ag-ui/src/runtime/handler.ts",
    "find": "yield { type: 'run.started', runId, agent }",
    "replace": "yield { type: 'run.started', runId: '', agent }",
    "guarantee": "An unrecorded resume's RUN_STARTED carries runId as metadata.lugos.runId (README, Durable runs)"
  }
]
```

## Answer

Writer's single answer round (task lugos-aj9.4). Main (`44883bc`) was merged into `m10/ag-ui` first. Every change is in commit `272dd20`. After it the suite has 42 tests: 30 usage, 10 acceptance and 2 unit (it had 44). Catalogue: 43/43 caught ([`ag-ui.writer.json`](ag-ui.writer.json)). The challenger's 13 faults, plus the C10 trial fault: 14/14 caught ([`ag-ui.writer-challenger.json`](ag-ui.writer-challenger.json)). Fault runs used `--security-opt label=disable` without `:Z`, and `git status` was checked after each one.

| Finding | Answer |
|---|---|
| C1 | **Fixed.** `record-approval-requests`, test 2, is now titled `FR-AG5: …` (an interrupts hook that fails, then none at all). The FR-AG5 acceptance test is deleted, and all 7 of its faults are caught by the usage test. |
| C2 | **Fixed.** `serve-an-agent-to-an-ag-ui-client`, test 2, is now `FR-AG7: …`. It adds a non-JSON body and bodies without `threadId` or `messages`, resume entries sent to a handler without a `resume` hook, and a `start` that gives no input. It checks that the model is never called and that `start` runs only for the valid body. The FR-AG7 acceptance test is deleted. `c-not-json-body-rejects` is now caught by the usage test. |
| C3 | **Fixed.** `decide-in-start-who-runs-what`, test 2, is now `FR-AG8: …`. `start` returns a 429 with `Retry-After`, and the client receives that very `Response` (`toBe`) with its header and no stream; a throwing `start` gets a 500 that hides the secret. The FR-AG8 acceptance test is deleted. `c-start-response-rebuilt` is caught. |
| C4 | **Fixed.** In `resume-a-run-from-the-clients-answers`, test 1, the hook refuses an unknown interrupt with its own 409 and a text body, and the test checks both through `toBe` and `text()`. `c-resume-response-rebuilt` is caught. |
| C5 | **Fixed.** `map-run-events-with-agui-events`, test 4, adds a two-step run. Step 1 streams text and makes a tool call; `afterModel` denies step 2's tool-only reply. No `lugos.discarded` is emitted, and the denied tool call produces no `TOOL_CALL_START`. `c-stale-reply-across-steps` is caught. |
| C6 | **Fixed.** New `decide-in-start-who-runs-what`, test 4, `FR-AG9: …`. Sentinels in the `system` and `developer` messages, `tools`, `context` and `state`, with a `start` that forwards `JSON.stringify(body.messages)`. It asserts the FR-AG9 then-clause, including the exact tool list. The FR-AG9 acceptance test is deleted. |
| C7 | **Per the coordinator's ruling.** Usage tests do not import `@ag-ui/client`. The ten client-bound acceptance tests stay because their criteria require the official client. The reason "`src/` coverage" is removed from the registry. |
| C8 | **Fixed.** `resume-a-run-from-the-clients-answers` maps each entry with `answerOf`, as the guide does: `cancelled` gives `{ answer: 'denied', reason: 'cancelled' }`, and a resolved entry approves only on `payload.answer === 'approved'`. It is used in tests 1 to 3. New test 2: a cancelled answer does not run the tool, the model receives the denial, and the run ends with its answer. The other files keep their fixed approval because their task is something else (conversation, disconnect). |
| C9 | **Fixed.** The test is retitled "…a run paused on an approval, and of another paused by beforeModel… neither carries the instructions of the agent". |
| C10 | **Shown, catalogue not changed.** The catalogue is T2's, so I added nothing to it. The trial fault `c10-new-run-durable-dropped` (a `durable` that `start` returns is dropped for new runs) was run with the challenger's faults: all three `serve-a-durable-run` tests catch it, test 1 included. Open item for the coordinator: add it to `scripts/faults/ag-ui.json`. |
| C11 | **Answered in the registry.** `endOn` and `streamText: 'held'` are core options, documented by the usage tests of `@lugos/core`. Their AG-UI effect is carried by FR-TC7 and FR-HT3, which need the official client. The registry states that a cold reader of this package alone should not be expected to know them. |

Coverage of `packages/ag-ui/src` from the usage tests alone (Node 22): 98.83 % of lines and 96.96 % of branches. Gates: `scripts/ci-local.sh check` exits 0, `test-bun` 0, `test-node` 0.

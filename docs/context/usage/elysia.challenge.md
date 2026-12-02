# Challenge: the usage suite of `@lugos/elysia`

M10, task T4 (lugos-aj9.4). An adversarial review of the suite the writer left at `81de4f4` on `m10/elysia`: the catalogue replayed, 13 faults of my own planted, the suite read as a newcomer, and the guards and the registry ([`elysia.md`](elysia.md)) checked. I did not change tests, `src/` or the registry.

All commands ran in the pinned images, offline (`--network=none`). Every podman run used `--security-opt label=disable` and no `:Z`, because a concurrent `:Z` relabel of the parent checkout made a first run fail with `EACCES` half-way, leaving a fault planted in `resume.ts`; I restored it with `git checkout`, and the tree was clean before each run that followed.

## Catalogue replay

`bun scripts/faults.ts elysia` on the committed suite: **38 faults, 38 caught, 0 survived, 0 build errors.** The two baseline survivors (`unknown-request-among-known-not-404`, `resume-bound-to-route-key-not-agent-name`) are caught, by `decide-who-may-answer` and by four tests of `approve-edit-or-deny-a-tool-call`. **No fault caught in the baseline survives** (G-1 holds for the catalogue). The failing tests match the writer's report.

`pending-interrupt-loses-tool-input`: I confirm the writer. `@lugos/ag-ui` builds an interrupt from an `ApprovalRequest` with `toolCallId` only (`packages/ag-ui/src/domain/mapping.ts:104-123`, `interruptOf`), and `pendingEvents` (`mapping.ts:314-333`) uses nothing else of the request, so no response shows `call.input`. Only the kept internal `requestOf` test catches it.

## My faults

13 faults, none in the catalogue, each a guarantee the README states. I ran them on the committed suite and, to tell lost guards from gaps that were always there, on a copy of the tree whose `packages/elysia/test` came from `67d009e` (the suite before T3).

| Id | File | Guarantee (README) | Now | Before T3 |
|---|---|---|---|---|
| `ch-approved-extra-keys-accepted` | `domain/resume.ts` | An approval payload has no key but `answer` and `input`; otherwise 400 | **survived** | caught (`answerOf > refuses the payload 4`) |
| `ch-denied-reason-not-string-accepted` | `domain/resume.ts` | A denial's `reason` is a string; otherwise 400 | **survived** | caught (`answerOf > refuses the payload 7`) |
| `ch-elicitation-decline-extra-keys-accepted` | `domain/resume.ts` | `{ action: 'decline' \| 'cancel' }` with no other key; otherwise 400 | **survived** | caught (`elicitation answers > refuses the elicitation payload 6`) |
| `ch-resend-by-other-actor-accepted` | `domain/resume.ts` | A resend by another actor contradicts the recorded answers: 409 (Durable runs) | **survived** | caught (`planResume > gives 409 for an answer with another actor…`) |
| `ch-queue-ignores-prefix` | `runtime/plugin.ts` | `prefix` is a path prefix for both routes: `GET <prefix>/approvals` | **survived** | caught (`lugos > passes activities to the handler and serves its routes under the prefix`) |
| `ch-can-answer-asked-for-assignee` | `runtime/plugin.ts` | `canAnswer` is asked for the actor who resumes; a refused actor gets 403 | caught, FR-ASK9 only | caught, FR-ASK9 |
| `ch-can-answer-only-first-entry` | `runtime/plugin.ts` | `canAnswer` must return `true` for every entry | caught, FR-ASK9 and FR-EL4 only | same |
| `ch-unresolved-asker-records-nothing-silently` | `runtime/plugin.ts` | An `actor` Response on the interrupting request ends the run with `interrupt_not_recorded` | caught, FR-ASK9 only | same |
| `ch-assign-sees-no-actor` | `runtime/plugin.ts` | `assign` gets the request that raised the interrupts and its actor | caught, FR-ASK9 and FR-DU8 only | same |
| `ch-pending-interrupt-loses-message` | `domain/resume.ts` | A still-pending request keeps its message | caught (`recover-a-durable-run`, `requestOf`) | caught |
| `ch-pending-interrupt-loses-effect` | `domain/resume.ts` | A request listed again keeps its effect | caught (`recover-a-durable-run`, FR-MI5, `requestOf`) | caught |
| `ch-pending-interrupt-loses-outcome-unknown` | `domain/resume.ts` | An unknown-outcome request listed again keeps its kind and key | caught (`recover-a-durable-run`) | caught |
| `ch-missing-run-state-gives-409` | `runtime/plugin.ts` | A run whose state the store does not hold gets 404 | survived | survived |

Totals on the committed suite: 8 caught, 5 survived. Before T3: 12 caught, 1 survived. **Five guarantees that the deleted tests guarded are now guarded by nothing.** The catalogue is a sample, so G-1 read on the catalogue alone misses them; G-1 says a test is removed only if every fault it caught is still caught, and these are faults it caught.

## Findings

### C1 — blocking: four answer and contradiction rules lost with the deleted `answerOf`, `planResume` and elicitation rows

Evidence: the first four faults above survive now and were caught by `unit/resume.test.ts` at `67d009e`. The registry justifies those deletions with "every answer form is shown through a resume in the usage tests" (`elysia.md`, `answerOf` row) and "each refusal is shown through a resume" (`planResume` row); neither is true. No usage test sends a payload with an extra key, a non-string reason, a decline with `content`, a bare `content` object, an `{ answer }` payload on an elicitation, or a resend by an actor other than the writer of the answer (`grep` of `packages/elysia/test/usage/` finds none). The README states each rule (Routes and status codes: "A bare `content` object, an `{ answer }` payload on an elicitation and an `ElicitResult` on an approval get 400"; Durable runs: "A resend by another actor contradicts the recorded answers and gets 409").

Expected change: in `decide-who-may-answer` (or `approve-edit-or-deny-a-tool-call`), one test where the browser sends malformed answers — `{ answer: 'approved', reason: 'x' }`, `{ answer: 'denied', reason: 42 }`, an `ElicitResult` on the approval — each getting 400 with the request still pending; in `ask-the-user-through-a-form`, `{ action: 'decline', content: {} }`, a bare `{ title, copies }` and `{ answer: 'approved' }` each getting 400 before `canAnswer` is asked; in `recover-a-durable-run` or `approve-edit-or-deny-a-tool-call`, the same resume resent by a second reviewer getting 409 while the writer's resend works. Then replay my four faults and correct the two registry rows.

### C2 — blocking: the queue under a prefix is no longer tested

Evidence: `ch-queue-ignores-prefix` (the queue served at `<prefix><prefix>/approvals`) survives now and was caught at `67d009e` by `unit/plugin.test.ts` "passes activities to the handler and serves its routes under the prefix", which read `GET /ai/approvals`. The registry says that test was "rewritten" as `serve-an-agent-over-http`, first test, but that test mounts no approvals, so the queue route is never read under a prefix. No acceptance test sets `prefix` (`grep -n "prefix" packages/elysia/test/acceptance` finds nothing). The README's minimal example reads `/ai/approvals`, but `readme-blocks` does not check what it prints, and the fault runner does not run it.

Expected change: in `list-the-approval-queue` (or the first `serve-an-agent-over-http` test, with approvals), mount the plugin with `prefix: '/ai'` and read the queue at `/ai/approvals`; correct the registry row.

### C3 — should-fix: the basic "who may answer" policy is shown by no usage test

Evidence: every resume in the usage tests comes from an actor that `canAnswer` allows (`editor`, or `alice` on her own question); the 403s there come from the edit policy, a non-`true` value or the asker check. Four of my faults (`ch-can-answer-asked-for-assignee`, `ch-can-answer-only-first-entry`, `ch-unresolved-asker-records-nothing-silently`, `ch-assign-sees-no-actor`) are caught only by FR-ASK9, FR-EL4 and FR-DU8. A newcomer reading `decide-who-may-answer` therefore never sees a reviewer outside the policy refused, consent checked per entry, `assign` routing by the asking actor (no usage test reads `assign`'s second argument), or a new run from an unauthenticated caller ending with `RUN_ERROR` `interrupt_not_recorded`. The file's header promises "who calls … who may answer … who is asked".

Expected change: extend `decide-who-may-answer` with a resume of two requests where `canAnswer` allows one and refuses the other for this actor (403, both pending), a reviewer whom the policy refuses (403), an `assign` that uses `{ actor }`, checked through `GET /approvals`, and a new run without a user ending with `interrupt_not_recorded`.

### C4 — should-fix: "a run resumes only on its own agent's route" is shown by no usage test

Evidence: catalogue fault `resume-on-other-agent-route-accepted` is caught only by FR-EL5 (replay). The README lists it as a security note, and serving several agents is a natural user task. No usage test mounts two agents.

Expected change: a usage test (in `serve-an-agent-over-http` or its own file) mounting two agents, where a resume posted to the other agent's route gets 404 and the request stays pending, then the same resume on the right route runs.

### C5 — should-fix: FR-EL7 duplicates `serve-an-agent-over-http`

Evidence: FR-EL7 (`acceptance/plugin.test.ts:396`) checks the missing hooks, the shared agent name, the unknown agent and the plugin without approvals (queue 404, resume 400, `interrupt_not_recorded`). The second and third usage tests of `serve-an-agent-over-http` check the same things through the public entry point. In the replay, FR-EL7 alone catches no fault (`missing-assign-hook-accepted`, `duplicate-agent-names-accepted` and `unknown-agent-gives-400` also fail the usage tests), and none of my 13. Its only recorded reason is "Criterion carrier", yet the writer already moved FR-EL6 to a usage test in the same situation.

Expected change: move the ID FR-EL7 to the usage test (the official client's unknown-agent path is the only difference; keep it there if it matters) and delete the acceptance test. Then rerun `check-criteria`.

### C6 — nit: `ch-missing-run-state-gives-409` points at a branch that is likely dead

Evidence: a record whose run has no state reads as another agent's run at step 3 (`desk.runAgent` gives `undefined`), so FR-EL5's "missing run state" case gets 404 there (`plugin.ts:140-142`), and `ready.reason === 'missing'` (`plugin.ts:171`) is reached only if the state disappears between the lookups and the claim. The fault survives before and after T3.

Expected change: none to the suite. Note it in the registry's survivors section, as an equivalent fault in practice.

### C7 — nit: the registry's coverage paragraph will be stale

Evidence: `elysia.md`: "the usage tests import the built `dist/` and add no coverage". My Node run (`elysia-challenge-node.log`, exit 0) gives `resume.ts` 93.5 % lines and 83.2 % branches, with `sameJson`'s array and object branches uncovered (lines 72, 75-79), although `approve-edit-or-deny-a-tool-call` runs them through `dist/`. That matches the paragraph today, but the coordinator is making usage tests count toward coverage of `src/`.

Expected change: after that change, update the numbers and the sentence.

### C8 — nit: a type-only test and a loose title

Evidence: the fourth test of `decide-who-may-answer` ("when they are typed") is type assertions plus `expect(approvals).toBeDefined()`, which checks nothing at run time. Its title has no real When. In `list-the-approval-queue.test.ts:41`, `calls` holds tool names (glossary: say *tool call*).

Expected change: either fold the `@ts-expect-error` on `assign` into a runnable test, or give the type test a When/Then title on what the types refuse. Rename `calls` to `toolCalls` or `tools`.

### C9 — nit: the README line on usage tests names six tasks out of eight

Evidence: `packages/elysia/README.md:7` lists "serving an agent, approving, asking through a form, the queue, durable runs, conversations"; "deciding who may answer" and "wrapping the desk" are missing. FR-USE8 holds (the folder is linked).

Expected change: name the eight tasks, or none.

## Guards and claims checked

- **G-1, criteria:** `bun scripts/check-criteria.ts` is green; FR-EL6 is carried by `list-the-approval-queue`, and every other elysia ID is still where it was. On the catalogue, no fault caught before survives. On faults outside it, C1 and C2.
- **G-2:** no deleted test names an issue id (`git diff 67d009e..HEAD -- packages/elysia/test | grep '^-' | grep -o 'lugos-[a-z0-9.]*'` is empty). The FR-RV4 regression is kept, and so is `denyNetwork` (FR-EL1). Node 22 with coverage passes (`vitest run --coverage`, exit 0, 771 tests): elysia `plugin.ts` 98.41 % lines and 90.56 % branches, `resume.ts` 93.5 % and 83.2 %, the package threshold met over the package. The core thresholds are unchanged.
- **`check-usage`:** `@lugos/elysia .: 3/3 used, 0 excluded, 0 missing`; `exclusions.json` is `{}`. The usage tests import only `@lugos/*` entry points, `elysia` and `vitest`.
- **Counts:** 35 tests after (14 acceptance, 2 unit, 19 usage), checked file by file in the Vitest output. True.
- **Public text:** no vendor or framework name other than Elysia (the package's peer) in the usage tests or the registry. *Model call*, *tool call* and *step* are used correctly, except C8.
- **Newcomer read:** each usage file opens with its task and a link to the guide or README section, builds its whole app inline, and reads as a copyable program. The usage tests mock nothing beyond the scripted model and memory stores. `wrap-the-approval-desk` wraps a real desk, which is a user task in its own right.

## Fault catalogue used (13 faults, run with `bun scripts/faults.ts elysia` after copying it over `scripts/faults/elysia.json`, then `git checkout scripts/faults/elysia.json`)

```json
[
  {
    "id": "ch-approved-extra-keys-accepted",
    "file": "packages/elysia/src/domain/resume.ts",
    "find": "if (answer === 'approved' && onlyKeys(payload, ['answer', 'input'])) {",
    "replace": "if (answer === 'approved') {",
    "guarantee": "A tool approval payload is { answer: 'approved', input? } with no other key; anything else gets 400 before anything is written (README, Resume entries)."
  },
  {
    "id": "ch-denied-reason-not-string-accepted",
    "file": "packages/elysia/src/domain/resume.ts",
    "find": "return typeof reason === 'string' ? { answer, reason } : undefined",
    "replace": "return { answer, reason: String(reason) }",
    "guarantee": "A denial's reason is a string; any other reason makes the payload invalid and gets 400 (README, Resume entries)."
  },
  {
    "id": "ch-elicitation-decline-extra-keys-accepted",
    "file": "packages/elysia/src/domain/resume.ts",
    "find": "return declined && onlyKeys(payload, ['action']) ? { answer: 'denied', action } : undefined",
    "replace": "return declined ? { answer: 'denied', action } : undefined",
    "guarantee": "An elicitation decline or cancel is MCP's ElicitResult with no other key; extra keys get 400 (README, Resume entries)."
  },
  {
    "id": "ch-resend-by-other-actor-accepted",
    "file": "packages/elysia/src/domain/resume.ts",
    "find": "    record.answeredBy !== actor ||\n",
    "replace": "    (actor === '' && record.answeredBy !== actor) ||\n",
    "guarantee": "A resend by another actor contradicts the recorded answers and gets 409 (README, Durable runs; 409 row)."
  },
  {
    "id": "ch-can-answer-asked-for-assignee",
    "file": "packages/elysia/src/runtime/plugin.ts",
    "find": "await canAnswer(actor, record, answer)",
    "replace": "await canAnswer(record.assignees[0] ?? actor, record, answer)",
    "guarantee": "canAnswer is asked for the actor who resumes, so an actor the policy refuses gets 403 (README, Options and 403 row)."
  },
  {
    "id": "ch-can-answer-only-first-entry",
    "file": "packages/elysia/src/runtime/plugin.ts",
    "find": "for (const { record, answer } of plan.answers) {\n      if ((await canAnswer",
    "replace": "for (const { record, answer } of plan.answers.slice(0, 1)) {\n      if ((await canAnswer",
    "guarantee": "canAnswer must return true for every entry and its answer, else 403 (README, 403 row)."
  },
  {
    "id": "ch-unresolved-asker-records-nothing-silently",
    "file": "packages/elysia/src/runtime/plugin.ts",
    "find": "if (actor instanceof Response) throw new Error('the asker is not resolved')",
    "replace": "if (actor instanceof Response) return {}",
    "guarantee": "When actor returns a Response for the request that raised interrupts, nothing is recorded and the run ends with RUN_ERROR interrupt_not_recorded (README, Options)."
  },
  {
    "id": "ch-assign-sees-no-actor",
    "file": "packages/elysia/src/runtime/plugin.ts",
    "find": "assign(events, { request, actor })",
    "replace": "assign(events, { request, actor: 'anonymous' })",
    "guarantee": "assign is given the request that raised the interrupts and its actor (README, Options)."
  },
  {
    "id": "ch-pending-interrupt-loses-message",
    "file": "packages/elysia/src/domain/resume.ts",
    "find": "reason: requestReason ?? '',",
    "replace": "reason: requestReason === undefined ? '' : '',",
    "guarantee": "A still-pending request listed in a partial resume's interrupt outcome keeps its message (the request reason)."
  },
  {
    "id": "ch-pending-interrupt-loses-effect",
    "file": "packages/elysia/src/domain/resume.ts",
    "find": "...(effect !== undefined && { effect }),",
    "replace": "...(effect !== undefined && {}),",
    "guarantee": "A still-pending request listed again keeps its effect in metadata.lugos (README, Durable runs: a resend lists it again with its kind and key)."
  },
  {
    "id": "ch-pending-interrupt-loses-outcome-unknown",
    "file": "packages/elysia/src/domain/resume.ts",
    "find": "...(outcomeUnknown !== undefined && { outcomeUnknown }),",
    "replace": "...(outcomeUnknown !== undefined && {}),",
    "guarantee": "A still-pending unknown-outcome request listed again keeps reason outcome_unknown and its idempotency key."
  },
  {
    "id": "ch-missing-run-state-gives-409",
    "file": "packages/elysia/src/runtime/plugin.ts",
    "find": "return refuse(ready.reason === 'missing' ? 404 : 409)",
    "replace": "return refuse(409)",
    "guarantee": "A resume of a run whose state the store does not hold gets 404, not 409 (README, 404 row)."
  },
  {
    "id": "ch-queue-ignores-prefix",
    "file": "packages/elysia/src/runtime/plugin.ts",
    "find": "return app.get('/approvals', async ({ request }) => {",
    "replace": "return app.get(`${prefix}/approvals`, async ({ request }) => {",
    "guarantee": "The queue is served at GET <prefix>/approvals, under the same prefix as the run route (README, Routes; Options, prefix: a path prefix for both routes)."
  }
]
```

## Answer

The writer's single round (lugos-aj9.4), on `m10/elysia` after merging main (44883bc: usage tests now count toward the Node coverage of `src/`). Tests in `460aab5`; registry, fault report and this answer in the commit that follows. Catalogue on the final suite: 38 of 38 caught. The challenger's 13 faults: 12 caught; `ch-missing-run-state-gives-409` survives (C6).

- **C1, fixed** (`460aab5`). `decide-who-may-answer`, new test "…when the browser sends a malformed answer…": `{ answer: 'approved', reason }`, `{ answer: 'denied', reason: 42 }`, `{ action: 'decline' }` and a bare object on a tool approval each get 400, before `canAnswer` is asked, the request pending, nothing run. `ask-the-user-through-a-form`, first test: a decline with `content`, a bare content object and `{ answer: 'approved' }` each get 400 before `canAnswer`. `approve-edit-or-deny-a-tool-call`, partial-resume test: the chief editor resends the editor's answers and gets 409, before `canAnswer` is asked about him; the editor's resend then runs. The 409 status alone would not catch `ch-resend-by-other-actor-accepted`, because the `@lugos/hitl` desk refuses the write as `conflict` anyway, so the test asserts the policy is never asked. Caught now: `ch-approved-extra-keys-accepted`, `ch-denied-reason-not-string-accepted` (`decide-who-may-answer`), `ch-elicitation-decline-extra-keys-accepted` (`ask-the-user-through-a-form`), `ch-resend-by-other-actor-accepted` (`approve-edit-or-deny-a-tool-call`). The registry rows for `answerOf`, `planResume` and the elicitation answers are corrected.
- **C2, fixed** (`460aab5`). `list-the-approval-queue`, FR-EL6: the plugin is mounted with `prefix: '/ai'`, and the runs and the queue are read under it (`/ai/approvals`, 200 and 401). `ch-queue-ignores-prefix` is caught. The registry row is corrected.
- **C3, fixed** (`460aab5`). `decide-who-may-answer`: the writer resuming her own request gets 403 (the policy refuses her). A new test sets a policy per tool (editors approve `publish`, archivists `archive`) and an `assign` that routes interns' requests to a mentor through `{ actor }`, checked through the mentor's `GET /approvals`. A resume answering both requests as the editor gets 403 with both pending, each reviewer answers their own, and a run started without a user ends with `RUN_ERROR` `interrupt_not_recorded` with nothing queued. All four faults are now also caught by this usage test.
- **C4, fixed** (`460aab5`). `serve-an-agent-over-http`, new test: a writer and a translator, both with a `publish` tool. The writer's resume posted to the translator's route gets 404 with the request pending and no tool run; on the writer's route it runs the writer's tool. `resume-on-other-agent-route-accepted` is caught there too.
- **C5, fixed** (`460aab5`). The acceptance FR-EL7 is deleted. Its ID now heads a usage test in `serve-an-agent-over-http` that merges the missing-hook, shared-name and no-approvals checks and adds the unknown agent, posted raw: 404 and no event stream. `check-criteria` is green.
- **C6, accepted as a note.** No test change. The registry's survivors section records `ch-missing-run-state-gives-409` as equivalent in practice: the 404 comes at the lookups, and `missing` from `resumeOptions` needs a race between the lookups and the claim.
- **C7, fixed.** The registry's coverage paragraph now gives post-44883bc numbers. Whole suite: `plugin.ts` 100 % lines and 96.22 % branches, `resume.ts` 98.7 % and 91.2 %. Usage tests alone: 98.57 % lines and 88.2 % branches over the package.
- **C8, fixed** (`460aab5`). The type test of `decide-who-may-answer` is renamed to a When/Then on what TypeScript accepts and refuses. In `list-the-approval-queue`, `calls` is renamed `toolCalls`.
- **C9, fixed** (`460aab5`). The README line names the eight tasks.

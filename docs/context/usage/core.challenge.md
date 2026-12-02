# Challenge of the core usage suite

M10 task T4 for `@lugos/core` (`lugos-aj9.4`). The challenger did not write the suite. It replayed the writer's catalogue, planted 17 faults of its own, read the 16 usage files as a newcomer would, and checked the guards (G-1, G-2) and the registry's claims. Target: branch `m10/core` at `cd4ff92`.

## Replay of the catalogue (FR-USE4)

`bun scripts/faults.ts core` on the committed suite, in the pinned Bun image: **97 faults, 97 caught, 0 survived, 0 build errors.** No fault caught in [core.baseline.json](core.baseline.json) survives. Every catalogue fault is caught by at least one usage test, as the registry says. No pre-existing test catches a catalogue fault on its own: the 10 tests that alone catch a fault are all usage tests.

Other checks that hold:

- Test counts: 183 tests in 40 files after the change (Vitest), 74 of them usage tests. Before: 27 files at `67d009e`.
- `check-usage`: `@lugos/core .: 81/92 used, 11 excluded, 0 missing`.
- `check-criteria`: every accepted milestone is covered (M10 is not in exit yet).
- `scripts/ci-local.sh test-node` on the branch: exit 0, 844 tests pass, and the thresholds hold. Core domain is at 98.98 % of lines and 98.3 % of branches, runtime at 94.34 % and 91.08 %, which matches the registry.
- Imports: only `@lugos/core`, `vitest` and `@standard-schema/spec` (types).
- Every test name is a Given/When/Then title. The words follow the glossary (*model call*, *tool call*, *step*; *turn* appears only in the scripted models). No vendor or framework is named.
- The README links the usage tests (FR-USE8).

## Faults planted by the challenger

These faults are not in the catalogue. Each is a realistic bug that a user meets through the public API and that the README or the guide promises against. Each fault was planted alone with the runner (catalogue swapped in, then restored with `git checkout scripts/faults/core.json`; `git status` was clean after every run). The catalogue is at the end of this file.

| Fault | File | Guarantee | Outcome | Caught by |
|---|---|---|---|---|
| `ch-caller-signal-ignored` | src/runtime/agent.ts | Aborting `RunOptions.signal` ends the run with `aborted` | caught | 4 usage tests and 12 others |
| `ch-default-parallel-eight` | src/runtime/agent.ts | Without `maxParallelTools`, at most 4 tool calls run at a time (README: "default 4") | caught | **no usage test**; only `unit/shell` "runs at most 4 tool calls at a time by default…" |
| `ch-tool-context-dropped` | src/runtime/agent.ts | Tools get the caller's `context` | caught | 5 usage tests and 2 others |
| `ch-system-after-user` | src/runtime/agent.ts | The instructions are the first message, as the system message | caught | 2 usage tests and 3 others |
| `ch-endon-with-output-accepted` | src/runtime/agent.ts | `defineAgent` throws for `endOn` together with `output` | caught | **no usage test**; only FR-TC2 (`agent.ts:122` is the one line of `agent.ts` the usage tests leave uncovered) |
| `ch-endon-live-text-accepted` | src/runtime/agent.ts | `defineAgent` throws for `streamText: 'live'` with `endOn` | caught | 1 usage test and FR-TC2 |
| `ch-undefined-result-not-null` | src/runtime/loop.ts | A tool that returns `undefined` sends `null` back as its value | caught | **no usage test**; only `unit/shell` (same test as above) |
| `ch-hook-messages-empty` | src/runtime/loop.ts | Hooks see `ctx.messages` (README `StepContext { runId, step, messages, usage, context }`) | caught | **no usage test**; only FR-PD4, as a side effect |
| `ch-hook-not-abortable` | src/runtime/loop.ts | On abort, the run does not wait for a hook or the output validator | caught | **no usage test**; only `abort-hooks` (5 cases) |
| `ch-external-not-journaled` | src/runtime/loop.ts | A durable run journals `external` tool calls as well as `write` ones | caught | **no usage test**; only `recovery` "journals an external tool call…" |
| `ch-predicate-sees-raw-input` | src/runtime/loop.ts | `needsApproval` is asked with the *validated* input (README) | **survived** | nothing |
| `ch-filter-loose-equality` | src/domain/filter.ts | A filter clause needs a strictly equal value | caught | 1 usage test |
| `ch-model-stream-not-closed` | src/runtime/loop.ts | An abort, or a break before `result`, closes the model stream (README) | caught | **no usage test**; only FR-X1 |
| `ch-tool-step-zero` | src/runtime/loop.ts | `ctx.step` is the current step | caught | 1 usage test and FR-T1 |
| `ch-terminal-break-aborts` | src/runtime/run-handle.ts | Breaking out at the terminal event aborts nothing (lugos-gdo) | **survived** | nothing; the deleted `run-handle` test caught it (see C1) |
| `ch-inputs-after-end-not-ignored` | src/domain/transition.ts | Once a run has ended, a later input changes nothing | caught | **no usage test**; only one `transition` test |
| `ch-nan-max-steps-accepted` | src/runtime/agent.ts | `defineAgent` throws for `maxSteps: NaN` or `Infinity` (lugos-50a) | **survived** | nothing; the deleted `configuration` test caught it (see C2) |

**Result: 14 of 17 caught, 3 survived.** Two of the survivors were caught by tests that this change deleted. 8 of the 14 caught faults are caught by no usage test.

## Findings

### C1, blocking: the lugos-gdo regression test was weakened when it was rewritten (G-2)

Commit `bbe3828` fixed lugos-gdo ("leaving the event stream before result or the terminal event aborts the run and closes the model stream"; red evidence `expect(closed).toBe(true) received false`). Its two tests in `acceptance/run-handle.test.ts` were deleted (registry rows 132 and 133). The rewrites in `usage/cancel-a-run.test.ts` dropped what those tests guarded:

- `cancel-a-run.test.ts:96` uses a finite model and no longer asserts that the model stream is closed. The old test used an endless model with `finally { closed = true }`. Only FR-X1, on the signal path, now catches `ch-model-stream-not-closed`; the break path has no test.
- `cancel-a-run.test.ts:120` is named "…then nothing is aborted…" but asserts only the result. The deleted test asserted `model.requests.map((r) => r.signal.aborted)` equals `[false]`. `ch-terminal-break-aborts` (`if (!ended) stop()` → `stop()`) **survives the whole final suite**. Planted in a scratch copy, the deleted test fails on it (`(fail) the run handle > given a consumer that breaks out at the terminal event…`) while all 5 `cancel-a-run` tests pass.

**Expected change:** restore both assertions in the usage tests. Use an endless model whose `finally` records the close, and assert `closed`. At the terminal event, assert that the model's `request.signal.aborted` is `false`. Add `ch-terminal-break-aborts` and `ch-model-stream-not-closed` to `scripts/faults/core.json`. Then correct registry rows 132 and 133, which say lugos-gdo is a regression.

### C2, blocking: the lugos-50a regression (NaN limits) is no longer tested (G-2)

lugos-50a, fixed in `bbe3828` with the red evidence "NaN limits did not throw", was guarded by `acceptance/configuration.test.ts` "given a budget whose maxSteps is not a positive integer…". That test covered `NaN` and `Infinity` for `maxSteps` and for both token limits. It was deleted (registry row 82) as a duplicate of FR-C4 and of `handle-a-run-that-stops-early`. Neither test covers `NaN` or `Infinity`: FR-C4 lists `0`, `-1` and `1.5`, and the usage test (`handle-a-run-that-stops-early.test.ts:327-333`) lists `0`, `1.5`, `-1`, `2.5` and `0.5`. `ch-nan-max-steps-accepted` (`!Number.isInteger(maxSteps) || maxSteps < 1` → `maxSteps < 1 || maxSteps % 1 > 0`) **survives**. G-1 also holds only on paper: the catalogue's `max-steps-zero-accepted` does not cover the defect that the deleted test was written for.

**Expected change:** add `NaN` and `Infinity` (for `maxSteps`, `maxInputTokens` and `maxOutputTokens`) to the list of configuration mistakes in the usage test, add `ch-nan-max-steps-accepted` to the catalogue, and say in the registry row that the deleted test was the lugos-50a regression.

### C3, should-fix: no test checks that `needsApproval` gets the validated input

The README (`Tool.needsApproval`) says that a tool call runs only if its predicate fails "for the validated input". `ch-predicate-sees-raw-input` (`needsApproval(input, ctx)` → `needsApproval(call.input, ctx)`) survives every test. The usage tool `transfer` (`approve-a-tool-call-and-resume.test.ts:70-79`) has a `validate` that returns its input unchanged, so the raw input and the validated input are equal. The kept test `unit/shell` "asks a needsApproval predicate with the validated input…" has no `validate` at all, so its name claims something it does not test (registry row 156 repeats that claim).

**Expected change:** make the usage validator normalise its input, for example by accepting `amount` as a string `"1500"` and returning a number. The predicate must then depend on the normalised value, so the test fails if the raw input is passed. Add the fault to the catalogue, and rename the shell test or delete it once the usage test covers it.

### C4, should-fix: behaviours the README promises have no usage test (FR-USE5 and the goal of M10)

Six of the challenger's faults are caught only by internal tests or by criterion tests, never by a usage test. The README promises each of these behaviours to users, and each fits an existing usage file:

| Fault | Belongs in | What to show |
|---|---|---|
| `ch-default-parallel-eight`, `ch-undefined-result-not-null` | answer-with-a-tool | default `maxParallelTools` of 4; `undefined` sent back as `null` |
| `ch-hook-not-abortable` | cancel-a-run | abort while a hook (or the output validator) never settles |
| `ch-external-not-journaled` | make-a-run-durable | an `external` tool call is journaled like a `write` call |
| `ch-endon-with-output-accepted` | end-a-run-with-an-answer-tool | `endOn` with `output` is refused (its configuration test lists the other choices but not this one) |
| `ch-hook-messages-empty` | guard-steps-with-middleware | a hook reads `ctx.messages` |

The writer kept the tests that catch these faults with the reason "no usage test shows it", which admits the gap. **Expected change:** move these behaviours into the usage files, add the faults to the catalogue, and then remove the internal tests that become redundant (`unit/shell` "runs at most 4 tool calls…", for example), unless they are regressions (see C5).

### C5, should-fix: the keep reasons in the registry are not the FR-USE5 reasons; some are now void and some regressions are not named

FR-USE5 lets a test with no unique fault and no unique export stay only for "a criterion ID it carries, a regression it guards, a contract case". On this suite, **none of the 109 kept pre-existing tests catches a catalogue fault on its own**. That was computed from `core.writer.json` and confirmed by the challenger's replay. Their reasons in the registry are therefore all that keeps them, and several are wrong:

- **Coverage is no longer a reason.** With main's `44883bc` applied to a scratch copy of this branch, the usage tests alone reach **99.2 % of lines and 92.4 % of branches** on `packages/core/src`. Usage plus acceptance tests reach 99.68 % and 96.04 %; the full suite reaches 99.84 % and 96.96 %. The 90 % and 85 % thresholds hold without any unit test, so "keeps loop.ts covered on src" (rows 152 and 154), "most of the src coverage (G-2)" (every `transition` row) and the Coverage paragraph of the Summary (line 12, "filter.ts now reads 0 %") are void once main is merged.
- **Regressions are not named.** `abort-hooks`, `incomplete-replies` and `long-run` come from `bbe3828` (lugos-yfo, lugos-d9z, lugos-ho1). The `recovery` cases "journals an external tool call…" and "recovers a conversation run…" come from `52eb82d` ("Fix the M5 judge findings"). These are real G-2 reasons and the registry should cite them instead of "no usage test shows it". The challenger's `ch-hook-not-abortable` and `ch-external-not-journaled` confirm that these tests guard something.
- **`transition.test.ts` (22 cases) is kept whole** on the ground that `packages/core/AGENTS.md` asks for exhaustive `transition()` tests. That file says only that decisions belong in the pure state machine, because "only pure code can be tested exhaustively"; it requires no test file. The invariant claim does hold for at least one case: `ch-inputs-after-end-not-ignored` is caught only by "charges a model call that fails after it was sent, then ends with run.error and ignores later inputs". No catalogue fault backs the other 21 cases as theirs alone. Three of them ("starts a run", "ends with aborted when the signal fires outside a model call…", "turns an interrupt from beforeModel or beforeTool…") catch no catalogue fault at all; outside `transition`, neither do `abort-hooks` "given a ${name} hook…" and `incomplete-replies` "given replies that finish with stop, tool-calls or other…".

**Expected change:** after merging main, give every kept test without a criterion ID either its regression ID or a catalogue fault that it alone catches; otherwise merge it into a usage test or delete it. For `transition.test.ts`, keep the cases that guard invariants no public seam shows, each backed by a catalogue fault (for example `ch-inputs-after-end-not-ignored`), and justify or remove the rest. Rewrite the Coverage paragraph with the measurement taken after the merge.

### C6, nit: the registry reports 0 faults for run-with-the-users-own-model

Registry row 38 gives `run-with-the-users-own-model` "3 | 0" (tests | faults). `core.writer.json` shows that it catches 2 faults, one of them alone: `per-run-model-other-id-accepted`. **Expected change:** correct the count.

### C7, nit: type annotations added only to cover exports make the first example harder to read

`answer-with-a-tool.test.ts` is the first program a newcomer reads, and it imports 34 names. Several constants exist only so that `check-usage` sees a type used: `const readOnly: Effect = 'read'` (81), `const end: StopReason = 'end'` (174), `const toolCalls: FinishReason` (69), and the seven message and part constants at 202-208, which rebuild the expected history from typed pieces. The same pattern appears in `end-a-run-with-an-answer-tool.test.ts:88,185` and `return-structured-output.test.ts:88`. The test `randomIds` (`answer-with-a-tool.test.ts:321`) does not belong to the task "answer with a tool". **Expected change:** prefer `satisfies` and `expectTypeOf` where the type is the point, keep plain literals elsewhere, and move the `randomIds` test to the file whose task it serves (for example `stream-a-run-to-a-client`, where run ids are visible).

### C8, nit: the transcription test mostly asserts its own test double

`transcribe-a-voice-message.test.ts:62-63` asserts what the scripted transcriber was given and what it returned. The core never calls a `TranscriptionPort`, so the test catches one fault, and another test catches that one too. It stays only for its 4 unique exports. That is legitimate, but it should say so, in the same way the exclusions are explained for `ApprovalStore` and `RunStore`. Note the inconsistency: those two store ports, which the core does not call either, are excluded, while the transcription and embedding ports, which it also does not call, get tests. **Expected change:** add one comment line in the test saying that the core only declares the port, and drop the two assertions on the double.

### C9, nit: the store-port exclusions should be revisited at T5

The 11 exclusions in `exclusions.json` are honest today: `dependency-graph.json` gives the core no test edge. But `check-usage` counts an export as used by a usage test of any package. Once the hitl usage tests import `ApprovalStore`, `RunStore` and their records from `@lugos/core`, these exclusions become stale. **Expected change:** at integration (T5), drop every exclusion that another package's usage tests now cover.

## Summary by severity

- **Blocking (2):** C1, the lugos-gdo regression assertions lost (`ch-terminal-break-aborts` survives); C2, the lugos-50a NaN and Infinity regression lost (`ch-nan-max-steps-accepted` survives).
- **Should-fix (3):** C3, the validated input given to `needsApproval` is untested; C4, six behaviours the README promises have no usage test; C5, the keep reasons are not FR-USE5 reasons, the coverage reasons are void after `44883bc`, and the regressions are not named.
- **Nit (4):** C6 to C9.

## Challenger's catalogue

These faults use the same format as `scripts/faults/core.json`. The writer should add those named in C1 to C4.

```json
[
  {"id": "ch-caller-signal-ignored", "file": "packages/core/src/runtime/agent.ts", "find": "const signal = options?.signal ? AbortSignal.any([options.signal, stop.signal]) : stop.signal", "replace": "const signal = stop.signal", "guarantee": "Aborting the caller's RunOptions.signal ends the run with aborted."},
  {"id": "ch-default-parallel-eight", "file": "packages/core/src/runtime/agent.ts", "find": "const { maxParallelTools = 4 } = config", "replace": "const { maxParallelTools = 8 } = config", "guarantee": "Without maxParallelTools, at most 4 tool calls of a reply run at a time."},
  {"id": "ch-tool-context-dropped", "file": "packages/core/src/runtime/agent.ts", "find": "context: options?.context,", "replace": "context: undefined,", "guarantee": "Tools receive the caller's RunOptions.context as ctx.context."},
  {"id": "ch-system-after-user", "file": "packages/core/src/runtime/agent.ts", "find": "messages.unshift({ role: 'system', content: instructions })", "replace": "messages.push({ role: 'system', content: instructions })", "guarantee": "The instructions are the first message, the system message, before the user's input."},
  {"id": "ch-endon-with-output-accepted", "file": "packages/core/src/runtime/agent.ts", "find": "if (endOn !== undefined && output !== undefined) {", "replace": "if (endOn !== undefined && output !== undefined && false) {", "guarantee": "defineAgent throws LugosConfigError for endOn with output."},
  {"id": "ch-endon-live-text-accepted", "file": "packages/core/src/runtime/agent.ts", "find": "if (endOn !== undefined && config.streamText === 'live') {", "replace": "if (endOn !== undefined && config.streamText === 'live' && false) {", "guarantee": "defineAgent throws LugosConfigError for streamText: 'live' with endOn."},
  {"id": "ch-undefined-result-not-null", "file": "packages/core/src/runtime/loop.ts", "find": "JSON.parse(JSON.stringify(value ?? null))", "replace": "JSON.parse(JSON.stringify(value) ?? '\"\"')", "guarantee": "A tool that returns undefined sends null back to the model as a value result."},
  {"id": "ch-hook-messages-empty", "file": "packages/core/src/runtime/loop.ts", "find": "      messages: state.messages,\n", "replace": "      messages: [],\n", "guarantee": "Hooks see the run's messages so far in ctx.messages."},
  {"id": "ch-hook-not-abortable", "file": "packages/core/src/runtime/loop.ts", "find": "const settled = await Promise.race([abort.fired.then(() => aborted), done])", "replace": "const settled = await done", "guarantee": "On abort the run ends at once without waiting for a middleware hook or the output validator."},
  {"id": "ch-external-not-journaled", "file": "packages/core/src/runtime/loop.ts", "find": "tool.effect !== 'read' && begun === undefined", "replace": "tool.effect === 'write' && begun === undefined", "guarantee": "A durable run saves begin and settle around each external tool call too."},
  {"id": "ch-predicate-sees-raw-input", "file": "packages/core/src/runtime/loop.ts", "find": "? await tool.needsApproval(input, ctx)", "replace": "? await tool.needsApproval(call.input, ctx)", "guarantee": "A needsApproval predicate is asked with the validated input."},
  {"id": "ch-filter-loose-equality", "file": "packages/core/src/domain/filter.ts", "find": "metadata[key] === clause[key]", "replace": "metadata[key] == clause[key]", "guarantee": "A filter clause holds only on a strictly equal value."},
  {"id": "ch-model-stream-not-closed", "file": "packages/core/src/runtime/loop.ts", "find": "if (open) parts?.return?.().catch(() => {})", "replace": "if (open && false) parts?.return?.().catch(() => {})", "guarantee": "Aborting a run, or breaking out before result, closes the model stream."},
  {"id": "ch-tool-step-zero", "file": "packages/core/src/runtime/loop.ts", "find": "const ctx = { context, signal, step, callId, idempotencyKey, ...asked }", "replace": "const ctx = { context, signal, step: step - 1, callId, idempotencyKey, ...asked }", "guarantee": "A tool's ctx.step is the run's current step number."},
  {"id": "ch-terminal-break-aborts", "file": "packages/core/src/runtime/run-handle.ts", "find": "if (!ended) stop()", "replace": "stop()", "guarantee": "Breaking out of the events at the terminal event aborts nothing: the model's signal stays unaborted (lugos-gdo)."},
  {"id": "ch-inputs-after-end-not-ignored", "file": "packages/core/src/domain/transition.ts", "find": "if (state.status === 'finished') return { state, commands: [] }", "replace": "if (state.status === 'finished' && input.type === 'start') return { state, commands: [] }", "guarantee": "Once a run has ended, no later input changes it: exactly one terminal event, and it is the last."},
  {"id": "ch-nan-max-steps-accepted", "file": "packages/core/src/runtime/agent.ts", "find": "if (!Number.isInteger(maxSteps) || maxSteps < 1) {", "replace": "if (maxSteps < 1 || maxSteps % 1 > 0) {", "guarantee": "defineAgent throws LugosConfigError for maxSteps NaN or Infinity (lugos-50a)."}
]
```

## Answer

Writer's single answer round (T4, `lugos-aj9.4`), after merging main (`44883bc`: usage tests now count toward coverage of `src/`). Test changes are in `1bdde9b`; the registry, the reports and this section are in the commit that follows it. The challenger's 17 faults, rerun on the final suite: **17 caught, 0 survived** ([core.writer-challenger.json](core.writer-challenger.json)); 16 are caught by a usage test. The catalogue on the final suite: 97 of 97 caught, each by a usage test ([core.writer.json](core.writer.json)).

- **C1, fixed (`1bdde9b`).** cancel-a-run "given a consumer that breaks out of the events before reading result…" uses a model that yields 1000 deltas and records the close in `finally`, and asserts `closed`, the aborted signal and `aborted`. "…breaks out at the terminal event…" asserts that the model's `request.signal.aborted` is `false`. `ch-model-stream-not-closed` and `ch-terminal-break-aborts` are now caught by these usage tests. Registry rows of the two deleted `run-handle` tests name lugos-gdo.
- **C2, fixed (`1bdde9b`).** handle-a-run-that-stops-early lists `NaN` and `Infinity` for `maxSteps`, `maxInputTokens` and `maxOutputTokens`. `ch-nan-max-steps-accepted` is caught. The registry row of the deleted `configuration` test names lugos-50a.
- **C3, fixed (`1bdde9b`).** The transfer validator in approve-a-tool-call-and-resume accepts `"amount":"2,500"` and returns `2500`; given the raw input, the predicate `input.amount >= 1000` compares `"2,500"` (NaN) and lets the transfer run without approval, so 5 usage tests catch `ch-predicate-sees-raw-input`. A new usage case shows a beforeTool interrupt with a fresh id and the tool effect. `unit/shell.test.ts` is deleted.
- **C4, fixed (`1bdde9b`).** answer-with-a-tool: five tool calls without `maxParallelTools` run at most four at a time, and `undefined` goes back as `null`. guard-steps-with-middleware: an afterModel hook reads `ctx.runId`, `step`, `messages`, `usage` and `context`. end-a-run-with-an-answer-tool: `endOn` with `output` throws `LugosConfigError`. make-a-run-durable: an `external` tool gets the same save points as a `write` tool. cancel-a-run: abort while each of the four hooks or the output validator never settles ends the run at once. Each of the six faults is now caught by a usage test. The internal tests that became redundant are deleted (`unit/shell`), except the regression tests (`abort-hooks`, `recovery`), which G-2 keeps.
- **C5, fixed (registry).** Every kept case without a criterion ID now names its regression: lugos-yfo (`abort-hooks`), lugos-d9z (`incomplete-replies`), lugos-ho1 (`long-run`), the M5 judge findings C19 and C46 (`recovery`, `52eb82d`), the M6 judge fix (`returned-ask`, `c973b5c`) and the M4 T2b resume ordering (`answer-channel`, `307b7dc`). `transition.test.ts` keeps only "charges a model call that fails after it was sent…", the sole guard of `ch-inputs-after-end-not-ignored`; the other 21 cases are deleted. The provider-data case is merged into keep-provider-data-between-model-calls. The Coverage paragraph is rewritten: the usage tests alone cover 99.52 % of the lines and 93.61 % of the branches of `packages/core/src`.
- **C6, fixed (registry).** The task table counts are recomputed from core.writer.json: run-with-the-users-own-model catches 2 faults.
- **C7, partly fixed (`1bdde9b`).** The `randomIds` test moved to stream-a-run-to-a-client. The typed constants (`Effect`, `StopReason`, `FinishReason`, the message parts) stay: each is the only use of its export, and it shows the type a reader would write; replacing them with `expectTypeOf` would make the first example read like a type test.
- **C8, fixed (`1bdde9b`).** The transcription test says that the core only declares the port, and no longer asserts its own double. It stays for its four exports.
- **C9, fixed early (this round).** After the merge, `ApprovalRecord`, `ApprovalStore`, `StoredRun`, `RunRecord` and `RunStore` are used by hitl, elysia and testing usage tests, so their exclusions are dropped (`check-usage`: `86/92 used, 6 excluded, 0 missing`). The other six stay excluded; recheck them at T5.

Tests: 183 (109 pre-existing, 74 usage) at T3 → 161 (84 pre-existing, 77 usage). Gates: `scripts/ci-local.sh check`, `test-bun` and `test-node` exit 0 on the answer commit.

### Faults to add to the catalogue

These are the challenger's faults named in C1 to C5, unchanged. Each is caught on the final suite.

```json
[
  {"id": "ch-terminal-break-aborts", "file": "packages/core/src/runtime/run-handle.ts", "find": "if (!ended) stop()", "replace": "stop()", "guarantee": "Breaking out of the events at the terminal event aborts nothing: the model's signal stays unaborted (lugos-gdo)."},
  {"id": "ch-model-stream-not-closed", "file": "packages/core/src/runtime/loop.ts", "find": "if (open) parts?.return?.().catch(() => {})", "replace": "if (open && false) parts?.return?.().catch(() => {})", "guarantee": "Aborting a run, or breaking out before result, closes the model stream."},
  {"id": "ch-nan-max-steps-accepted", "file": "packages/core/src/runtime/agent.ts", "find": "if (!Number.isInteger(maxSteps) || maxSteps < 1) {", "replace": "if (maxSteps < 1 || maxSteps % 1 > 0) {", "guarantee": "defineAgent throws LugosConfigError for maxSteps NaN or Infinity (lugos-50a)."},
  {"id": "ch-predicate-sees-raw-input", "file": "packages/core/src/runtime/loop.ts", "find": "? await tool.needsApproval(input, ctx)", "replace": "? await tool.needsApproval(call.input, ctx)", "guarantee": "A needsApproval predicate is asked with the validated input."},
  {"id": "ch-default-parallel-eight", "file": "packages/core/src/runtime/agent.ts", "find": "const { maxParallelTools = 4 } = config", "replace": "const { maxParallelTools = 8 } = config", "guarantee": "Without maxParallelTools, at most 4 tool calls of a reply run at a time."},
  {"id": "ch-undefined-result-not-null", "file": "packages/core/src/runtime/loop.ts", "find": "JSON.parse(JSON.stringify(value ?? null))", "replace": "JSON.parse(JSON.stringify(value) ?? '\"\"')", "guarantee": "A tool that returns undefined sends null back to the model as a value result."},
  {"id": "ch-hook-not-abortable", "file": "packages/core/src/runtime/loop.ts", "find": "const settled = await Promise.race([abort.fired.then(() => aborted), done])", "replace": "const settled = await done", "guarantee": "On abort the run ends at once without waiting for a middleware hook or the output validator."},
  {"id": "ch-external-not-journaled", "file": "packages/core/src/runtime/loop.ts", "find": "tool.effect !== 'read' && begun === undefined", "replace": "tool.effect === 'write' && begun === undefined", "guarantee": "A durable run saves begin and settle around each external tool call too."},
  {"id": "ch-endon-with-output-accepted", "file": "packages/core/src/runtime/agent.ts", "find": "if (endOn !== undefined && output !== undefined) {", "replace": "if (endOn !== undefined && output !== undefined && false) {", "guarantee": "defineAgent throws LugosConfigError for endOn with output."},
  {"id": "ch-hook-messages-empty", "file": "packages/core/src/runtime/loop.ts", "find": "      messages: state.messages,\n", "replace": "      messages: [],\n", "guarantee": "Hooks see the run's messages so far in ctx.messages."},
  {"id": "ch-inputs-after-end-not-ignored", "file": "packages/core/src/domain/transition.ts", "find": "if (state.status === 'finished') return { state, commands: [] }", "replace": "if (state.status === 'finished' && input.type === 'start') return { state, commands: [] }", "guarantee": "Once a run has ended, no later input changes it: exactly one terminal event, and it is the last."}
]
```

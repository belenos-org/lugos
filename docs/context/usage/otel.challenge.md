# Challenge: `@lugos/otel` usage suite

M10 task T4 (lugos-aj9.4). Challenger of the suite written in T3 (commits `bfc54ca` to `fabfaae`). I changed no test, no `src/` file and not the registry.

## Replay of the catalogue

`bun scripts/faults.ts otel` on the committed suite (pinned Bun 1.4.5 image): **70 faults, 69 caught, 1 survived, 0 build errors, 0 errors**. The per-fault outcomes match `otel.writer.json` exactly.

Compared with `otel.baseline.json`: **no fault caught in the baseline survives now** (FR-USE4 holds). The nine baseline survivors now caught are the ones the registry names. The remaining survivor, `object-delta-no-first-chunk`, has no public witness: `object.delta` is declared in `packages/core/src/domain/events.ts:23` and emitted by no package's `src/` (grep). I accept the writer's reason.

Faults caught by one test only, from the replay: 28. Two of them have no usage test among their catchers: `hrtime-nanoseconds-wrong` and `conversation-from-options-ignored`, both caught only by `acceptance/conventions.test.ts` (C5, C6). **No fault is caught by `acceptance/wrapper.test.ts` alone** (C1).

Operational note: my first replay crashed with `EACCES` while restoring `spans.ts` and left `step-number-off-by-one` planted, because another agent's container mounted the parent checkout with `:Z`, which recursively relabels this worktree. I restored the file with `git checkout`. Running with `--security-opt label=disable` (no relabel) fixed it. Fault runs in worktrees that sit inside a `:Z`-mounted checkout are not reliable.

## My faults (11, not in the catalogue)

Planted with the runner (catalogue swapped in, then `git checkout scripts/faults/otel.json`; tree clean afterwards): **7 caught, 4 survived**. Two of the catches come from the conformance suite only: `ch-chat-end-time-at-start` and `ch-hrtime-seconds-rounded`.

| Id | File | Guarantee | Outcome (catching suites) |
|---|---|---|---|
| `ch-run-error-children-status-unset` | `src/domain/spans.ts` | run.error ends every open span (not only the agent span) with status ERROR (guide, Failure cases; README) | survived |
| `ch-run-error-type-agent-only` | `src/domain/spans.ts` | run.error sets error.type on every open span, not only the agent span (guide, Failure cases; README) | survived |
| `ch-inner-context-not-forwarded` | `src/runtime/traced.ts` | The traced agent is an agent: a run's options, including its context, reach the inner agent and its tools (guide, step 3; README: 'behaves like any run handle') | survived |
| `ch-chat-end-time-at-start` | `src/domain/spans.ts` | A chat span runs from step.started to the step's usage, timed by the caller's clock (README span table; guide step 3) | caught (FR-OT1 spans follow the pinned conventions) |
| `ch-result-during-iteration-races` | `src/runtime/traced.ts` | Reading result while iterating does not take events away from the iterating consumer (README: the handle behaves like any run handle) | survived |
| `ch-tool-error-output-recorded-in-span-mode` | `src/domain/spans.ts` | Status descriptions and attributes are never built from error messages, even with content: 'span' (guide, Failure cases) | caught (record message content) |
| `ch-run-totals-exclude-estimates` | `src/domain/spans.ts` | The agent span's gen_ai.usage.input_tokens is the run's total, estimates included (README span table) | caught (FR-OT6 the fold; read run outcomes from spans; trace agent runs) |
| `ch-agent-model-full-id` | `src/domain/spans.ts` | The agent span's gen_ai.request.model is the model part of the id, split on its first ':' (README span table) | caught (FR-OT1 spans follow the pinned conventions; trace agent runs) |
| `ch-chat-output-tokens-are-input` | `src/domain/spans.ts` | A chat span holds that model call's output tokens (README span table) | caught (FR-OT1 spans follow the pinned conventions; trace agent runs) |
| `ch-denied-tool-has-error-type` | `src/domain/spans.ts` | A denied tool call is not an error: no error.type (guide, Failure cases) | caught (read run outcomes from spans) |
| `ch-hrtime-seconds-rounded` | `src/runtime/traced.ts` | Span times are the clock's readings as HrTime [seconds, nanoseconds] (README: clock times the spans) | caught (FR-OT1 spans follow the pinned conventions) |

Each survivor is observable through the public API. I confirmed this with throwaway usage-style probes, deleted afterwards. The context and result probes ran on the clean build and again with both runtime faults planted. The run.error probe ran on the clean build only, and shows the behaviour that the two `spans.ts` faults remove:

- `ch-run-error-*`: a `beforeTool` or `afterTool` middleware that throws ends the run with `run.error` while `execute_tool` is open. On the clean build, the probe shows the tool span `ERROR` with `error.type: 'Error'`. A model error (`model_incomplete`, an `error` part) emits `usage` before `run.error`, so in that scenario no child span is still open.
- `ch-inner-context-not-forwarded`: a tool reading `ctx.context` sees `{"userHash":"u-9f3a"}` on the clean build and `undefined` with the fault (logged as `[null]`).
- `ch-result-during-iteration-races`: the consumer iterates and reads `handle.result` after its first event. The clean build yields `run.started,step.started,text.delta,text.delta,usage,run.finished`, like the plain agent. With the fault it yields `run.started,text.delta,usage`.

## Findings

**C1 (should-fix): `acceptance/wrapper.test.ts` duplicates the like-any usage test.** Evidence: its only test title (`wrapper.test.ts:38`) equals `use-a-traced-agent-like-any-agent.test.ts:93` word for word, without the `FR-OT5:` prefix. Both tests run the same four scenarios. The replay shows no fault caught by `wrapper.test.ts` alone. The only recorded reason to keep it was Node coverage of `src/`, which the coordinator's ruling removes. Change: prefix the like-any test title with `FR-OT5:`, delete `acceptance/wrapper.test.ts` and `support/client.ts` (only `wrapper.test.ts` imports it), and update the registry row and the test counts. If you want to keep `wrapper.test.ts`'s `kind` and `child` checks, add them to the like-any `shape`. Re-run `test-node` once usage tests count toward coverage.

**C2 (should-fix): no test has a child span open at `run.error`.** Evidence: survivors `ch-run-error-children-status-unset` and `ch-run-error-type-agent-only`. The FR-OT2 title promises that "the errored run's open spans" get the error type and status, and the guide says "`run.error` ends every open span with status ERROR". But scenario 3 (`read-run-outcomes-from-spans.test.ts:127-138`) uses a stream without `finish`, which emits `usage` first, so only the agent span is open. Change: add a scenario where a middleware throws in `afterTool`, a bug a user can plausibly write. Assert that `execute_tool` and `invoke_agent` both have status ERROR and `error.type: 'Error'`. That also shows "else its name" in a usage test.

**C3 (should-fix): nothing checks that the traced agent forwards the run's options to the inner agent.** Evidence: survivor `ch-inner-context-not-forwarded`. The guide's complete program passes `context` and reads it in `runAttributes`, but no tool in the suite reads `ctx.context`, and the like-any comparison of traced and untraced runs passes no options. Change: in `attach-caller-identity.test.ts`, have `lookup` return something derived from `ctx.context`, and assert it in the result or a `tool.result` event. Alternatively, run the like-any traced and untraced comparison with `{ context }`.

**C4 (should-fix): nothing reads `result` while iterating.** Evidence: survivor `ch-result-during-iteration-races`. The README says the handle "behaves like any run handle", and `@lugos/core`'s handle supports reading `result` during iteration (`packages/core/src/runtime/run-handle.ts:75-80`, `released.then(drain)`). Change: in the like-any test, iterate a traced run, read `handle.result` after the first event, and assert that the events equal the plain run's and the awaited result equals the plain result.

**C5 (should-fix): no usage test shows `gen_ai.conversation.id` for a run started with a conversation.** Evidence: the replay shows `conversation-from-options-ignored` caught only by `FR-OT1 spans follow the pinned conventions`. The usage suite shows the id only after a resume. This is the common case in the README's span table. Change: in `read-run-outcomes-from-spans.test.ts`, before `exporter.reset()` (line 270), assert that every span of the first run has `gen_ai.conversation.id: 'conv-42'`.

**C6 (should-fix): "timed by my clock" is asserted on one whole-second reading.** Evidence: `trace-agent-runs.test.ts:125` checks only `run.startTime`, which is `[s, 0]`. `hrtime-nanoseconds-wrong`, `ch-chat-end-time-at-start` and `ch-hrtime-seconds-rounded` are caught only by the conformance suite. Change: also assert `firstChat.startTime`/`endTime`, `[s, 250e6]`/`[s, 500e6]` with the existing `fixedClock(T, 250)`, given the event order `run.started, step.started, usage, tool.call, tool.result, …`. That shows sub-second HrTime and that a chat span ends at its usage.

**C7 (should-fix): a vendor and product name appears in a public usage test.** Evidence: `trace-agent-runs.test.ts:52,72,74,78,90,100,101` use `ollama:llama3.2:3b`, and `docs/context/usage/otel.md:48` repeats it. The usage tests are public documentation (the M10 goal), and AGENTS.md says that public documentation names no other vendor. Change: use a neutral id that keeps the second `:`, such as `local:small-model:3b`.

**C8 (should-fix, corrects a writer finding): the dotted `not.toHaveProperty` is vacuous on Bun only.** Evidence:
- A probe on the pinned Bun image: `expect({'a.b': 1}).not.toHaveProperty('a.b')` passes; `not.toHaveProperty(['a.b'])` throws.
- Vitest 5.1.2 checks `Object.hasOwn(actual, propertyName)` before the path lookup (`node_modules/.bun/vitest@5.1.2+*/node_modules/vitest/dist/chunks/index.D5jWOaqm.js:1873`), so on `test-node` the assertion works.

The fault runner and `test-bun` use Bun. So `acceptance/conventions.test.ts:41` checks nothing there for the fixture's 13 `omitted` and 4 `on error` attributes, all of them dotted. A search of `packages/otel/test` finds no other dotted `not.toHaveProperty`: the other one, `trace-agent-runs.test.ts:205`, checks `'tracer'` (see C10). Change (allowed under G-2): `expect(span.attributes[attribute.name], label).toBeUndefined()`, which means the same on both runners. Correct the registry's finding: "vacuous under Bun's runner", not "cannot fail".

**C9 (nit): the "fresh module scope" of `acceptance/disabled.test.ts` is not fresh under Bun.** Evidence: a Bun probe with two test files shows that a module imported statically by one file is cached for the other file's dynamic `import()`, and that `globalThis` is shared. `conventions.test.ts` imports `../../src/index.ts` statically and runs first, so on Bun the FR-OT3 "import adds no `globalThis` key, no timer" checks observe a cached module. Vitest isolates files, so `test-node` keeps the guarantee. Change: say so in the registry reason and the test's header comment, or have the test run only under Vitest.

**C10 (nit): two assertions only check a literal the test itself wrote.** `trace-agent-runs.test.ts:205` checks `expect(withoutTracer).not.toHaveProperty('tracer')` on `{}`, and `attach-caller-identity.test.ts:94` checks `expect(nested).toBeTypeOf('function')`. The real checks are the `@ts-expect-error` lines, which `bun run typecheck` enforces (`packages/otel/tsconfig.test.json` includes `test`). Change: drop the runtime `expect`, or comment that the type check is the assertion.

**C11 (nit): the no-options loop at `attach-caller-identity.test.ts:86` would pass on zero spans.** Change: assert `toHaveLength(4)` on the second run's spans first.

**C12 (nit): the FR-OT2 usage test is one test of about 200 lines covering five scenarios** (`read-run-outcomes-from-spans.test.ts:29-228`). A newcomer cannot copy one task from it, and a failure does not say which scenario broke. Change: one `it` per scenario (tool error and denial; max_steps; run.error; approval and resume; recovery), with `FR-OT2` kept on the first or on each.

**C13 (nit): titles a newcomer cannot read, or that claim more than the test checks.** The FR-PD4 title (`record-message-content.test.ts:138`) refers to "the run of FR-PD1", which this file does not show. The like-any title (`:93`) claims spans "exported while the client completes the stream" but asserts them after completion. The FR-OT2 title says "the resumed call an execute_tool span" (the glossary word is *tool call*).

## Claims checked

- `check-criteria`: exit 0 (M6 28/28, M8 22/22). FR-OT2, FR-OT4, FR-OT7 and FR-PD4 are carried by usage tests; FR-OT1, FR-OT3, FR-OT5 and FR-OT6 remain in the kept tests.
- `check-usage`: `@lugos/otel .: 3/3 used, 0 excluded, 0 missing`. `exclusions.json` is `{".": {}}`.
- `scripts/ci-local.sh test-node`: exit 0, 162 files and 807 tests passed. Coverage: `otel/src/domain` 98.91 % lines and 92.53 % branches; `otel/src/runtime` 96.96 % lines and 86.48 % branches.
- G-2: no otel commit fixes a defect (`git log 67d009e -- packages/otel` shows only the M6 and M8 feature commits), so no regression test was at stake. The conformance suite is unchanged, and `denyNetwork` is untouched.
- Registry: the test counts (8 files and 9 tests before, 9 and 14 after), the baseline and final totals and the newly caught list are true. The coverage reason for `wrapper.test.ts` is superseded (C1).
- README: it links `test/usage` (FR-USE8).
- Usage tests import lugos only through `@lugos/core`, `@lugos/otel`, `@lugos/testing` and `@lugos/ag-ui`. `@lugos/ag-ui` is allowed in otel tests by `dependency-graph.json`.

## My fault catalogue

```json
[
  {
    "id": "ch-run-error-children-status-unset",
    "file": "packages/otel/src/domain/spans.ts",
    "find": "return { op: 'end', key, attributes: { ...own, ...failure }, failed: error !== undefined, at }",
    "replace": "return { op: 'end', key, attributes: { ...own, ...failure }, failed: error !== undefined && key === 'agent', at }",
    "guarantee": "run.error ends every open span (not only the agent span) with status ERROR (guide, Failure cases; README)"
  },
  {
    "id": "ch-run-error-type-agent-only",
    "file": "packages/otel/src/domain/spans.ts",
    "find": "return { op: 'end', key, attributes: { ...own, ...failure }, failed: error !== undefined, at }",
    "replace": "return { op: 'end', key, attributes: key === 'agent' ? { ...own, ...failure } : own, failed: error !== undefined, at }",
    "guarantee": "run.error sets error.type on every open span, not only the agent span (guide, Failure cases; README)"
  },
  {
    "id": "ch-inner-context-not-forwarded",
    "file": "packages/otel/src/runtime/traced.ts",
    "find": "const inner = agent.run(input, { ...runOptions, signal })",
    "replace": "const { context: _context, ...forwarded } = runOptions ?? {}\n      const inner = agent.run(input, { ...forwarded, signal })",
    "guarantee": "The traced agent is an agent: a run's options, including its context, reach the inner agent and its tools (guide, step 3; README: 'behaves like any run handle')"
  },
  {
    "id": "ch-chat-end-time-at-start",
    "file": "packages/otel/src/domain/spans.ts",
    "find": "return end({ ...rest, tokens }, chat.key, { ...reported }, false, now)",
    "replace": "return end({ ...rest, tokens }, chat.key, { ...reported }, false, chat.at)",
    "guarantee": "A chat span runs from step.started to the step's usage, timed by the caller's clock (README span table; guide step 3)"
  },
  {
    "id": "ch-result-during-iteration-races",
    "file": "packages/otel/src/runtime/traced.ts",
    "find": "result = consumer === 'iterator' ? released.then(drain) : drain()",
    "replace": "result = drain()",
    "guarantee": "Reading result while iterating does not take events away from the iterating consumer (README: the handle behaves like any run handle)"
  },
  {
    "id": "ch-tool-error-output-recorded-in-span-mode",
    "file": "packages/otel/src/domain/spans.ts",
    "find": "? { [ERROR_TYPE]: codeOf(output) }",
    "replace": "? { [ERROR_TYPE]: codeOf(output), ...(span && { [TOOL_RESULT]: output }) }",
    "guarantee": "Status descriptions and attributes are never built from error messages, even with content: 'span' (guide, Failure cases)"
  },
  {
    "id": "ch-run-totals-exclude-estimates",
    "file": "packages/otel/src/domain/spans.ts",
    "find": "input: state.tokens.input + inputTokens,",
    "replace": "input: state.tokens.input + (estimated === true ? 0 : inputTokens),",
    "guarantee": "The agent span's gen_ai.usage.input_tokens is the run's total, estimates included (README span table)"
  },
  {
    "id": "ch-agent-model-full-id",
    "file": "packages/otel/src/domain/spans.ts",
    "find": "...(model && { [MODEL]: model.name }),",
    "replace": "...(event.model !== undefined && { [MODEL]: event.model }),",
    "guarantee": "The agent span's gen_ai.request.model is the model part of the id, split on its first ':' (README span table)"
  },
  {
    "id": "ch-chat-output-tokens-are-input",
    "file": "packages/otel/src/domain/spans.ts",
    "find": "[OUTPUT_TOKENS]: outputTokens,",
    "replace": "[OUTPUT_TOKENS]: inputTokens,",
    "guarantee": "A chat span holds that model call's output tokens (README span table)"
  },
  {
    "id": "ch-denied-tool-has-error-type",
    "file": "packages/otel/src/domain/spans.ts",
    "find": "? { [RESULT_KIND]: 'denied' }",
    "replace": "? { [RESULT_KIND]: 'denied', [ERROR_TYPE]: 'denied' }",
    "guarantee": "A denied tool call is not an error: no error.type (guide, Failure cases)"
  },
  {
    "id": "ch-hrtime-seconds-rounded",
    "file": "packages/otel/src/runtime/traced.ts",
    "find": "return [Math.floor(ms / 1000), (ms % 1000) * 1e6]",
    "replace": "return [Math.round(ms / 1000), (ms % 1000) * 1e6]",
    "guarantee": "Span times are the clock's readings as HrTime [seconds, nanoseconds] (README: clock times the spans)"
  }
]
```

## Answer

Writer's single round (T4, lugos-aj9.4), after merging main `44883bc` (usage tests count toward the Node coverage of `src/`). All fixes are in one commit, "Answer the otel challenge"; the tests named below are in `packages/otel/test/usage/` unless stated.

- **C1 fixed.** `acceptance/wrapper.test.ts` and `support/client.ts` deleted. `use-a-traced-agent-like-any-agent.test.ts` carries `FR-OT5:` again, and its `shape` also compares `kind` and whether each span is a child of the agent span. Usage tests alone cover 99.36 % of lines and 95.19 % of branches of `packages/otel/src`; `test-node` exits 0.
- **C2 fixed.** `read-run-outcomes-from-spans.test.ts`, run.error test: an `afterTool` hook throws while `execute_tool lookup` is open; both that span and `invoke_agent` end ERROR with `error.type: 'Error'`, and no attribute holds the message. It catches `ch-run-error-children-status-unset` and `ch-run-error-type-agent-only`.
- **C3 fixed.** `attach-caller-identity.test.ts`: the tool reads `ctx.context.userHash` and the test asserts it saw `u-9f3a`. It catches `ch-inner-context-not-forwarded`.
- **C4 fixed.** `use-a-traced-agent-like-any-agent.test.ts`, second test: it reads `result` after the first event while iterating, then checks that the events equal the plain run's and that the result equals the plain result. It catches `ch-result-during-iteration-races`.
- **C5 fixed.** `read-run-outcomes-from-spans.test.ts`, conversation test: every span of the first run has `gen_ai.conversation.id: 'conv-42'` too. `conversation-from-options-ignored` is now also caught by a usage test.
- **C6 fixed.** `trace-agent-runs.test.ts`: the first chat span's `startTime` is `[s, 250e6]` and its `endTime` is `[s, 500e6]`. `hrtime-nanoseconds-wrong`, `ch-chat-end-time-at-start` and `ch-hrtime-seconds-rounded` are now also caught by *trace*.
- **C7 fixed.** The model id is `local:small-model:3b` in `trace-agent-runs.test.ts` and in the registry.
- **C8 fixed.** `acceptance/conventions.test.ts:41` now asserts `expect(span.attributes[attribute.name], label).toBeUndefined()`. The registry finding now reads "vacuous under Bun's runner", and notes that Vitest checks the own key first.
- **C9 fixed (text).** The header comment of `acceptance/disabled.test.ts` and its registry row now say that the module scope is fresh under Vitest only.
- **C10 fixed.** The runtime `expect`s on `withoutTracer` and `nested` are dropped. The variables are `_`-prefixed, and a comment says the `@ts-expect-error` line is the assertion.
- **C11 fixed.** The second run's spans are checked with `toHaveLength(4)` before the loop.
- **C12 fixed.** `read-run-outcomes-from-spans.test.ts` now has six tests, one per scenario. FR-OT2 is on the first one (tool error and denial). Each test builds its own provider with the in-file `memoryTracing`.
- **C13 fixed.**
  - The FR-PD4 title describes the run instead of pointing to FR-PD1.
  - The like-any title says the spans are "all exported once the client has read the whole stream".
  - The resume title says "its tool call an execute_tool span".

Replays:
- The catalogue, run with `--security-opt label=disable` against the `:Z` relabelling: 70 faults, 69 caught. No baseline-caught fault survives. The one survivor is still `object-delta-no-first-chunk`, which has no public witness.
- The challenger's 11 faults: 11 caught.
- Gates: `check`, `test-bun` and `test-node` all exit 0.

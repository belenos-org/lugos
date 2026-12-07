# Usage registry: `@lugos/tools` (M10, D-1)

The usage tests of `@lugos/tools` live in [packages/tools/test/usage/](../../../typescript/packages/tools/test/usage/). Each file is a complete offline program for one user task; it imports lugos only through `@lugos/*` entry points and runs with `@lugos/testing`'s `fakeModel`. Fault reports: [tools.baseline.json](tools.baseline.json) (the suite before M10) and [tools.writer.json](tools.writer.json) (the suite below), both from the catalogue [scripts/faults/tools.json](../../../scripts/faults/tools.json).

## User tasks

| User task | Exports used | Guide section | Usage test |
|---|---|---|---|
| Define a tool from a schema: the model sees its JSON Schema, only valid input reaches `execute`, and `execute` is typed | `defineTool` | [A complete program](../../guides/tools.md#a-complete-program) | [define-a-tool-from-a-schema.test.ts](../../../typescript/packages/tools/test/usage/define-a-tool-from-a-schema.test.ts) |
| Bring your own JSON Schema with any Standard Schema validator | `defineTool`, `ToolInputSchema`, `ToolValidator` | none | [bring-your-own-json-schema.test.ts](../../../typescript/packages/tools/test/usage/bring-your-own-json-schema.test.ts) |
| Validate what a tool returns | `defineTool` | [The steps](../../guides/tools.md#the-steps) | [validate-what-a-tool-returns.test.ts](../../../typescript/packages/tools/test/usage/validate-what-a-tool-returns.test.ts) |
| Report an expected failure to the model with a code | `defineTool` (with `toolError`, `isToolError` from `@lugos/core`) | [Failure cases](../../guides/tools.md#failure-cases) | [report-a-tool-failure-to-the-model.test.ts](../../../typescript/packages/tools/test/usage/report-a-tool-failure-to-the-model.test.ts) |
| Bound a tool call in time, deterministically in tests | `defineTool` | [Failure cases](../../guides/tools.md#failure-cases) | [bound-a-tool-call-in-time.test.ts](../../../typescript/packages/tools/test/usage/bound-a-tool-call-in-time.test.ts) |
| Cap the size of a tool result and recognise a truncated one | `defineTool`, `TruncatedResult` | [Failure cases](../../guides/tools.md#failure-cases) | [cap-the-size-of-a-tool-result.test.ts](../../../typescript/packages/tools/test/usage/cap-the-size-of-a-tool-result.test.ts) |
| Ask approval before a tool call (`needsApproval` true or a predicate) | `defineTool` | [A complete program](../../guides/tools.md#a-complete-program) | [ask-approval-before-a-tool-call.test.ts](../../../typescript/packages/tools/test/usage/ask-approval-before-a-tool-call.test.ts) |
| Declare a tool idempotent, from a shared definition | `defineTool`, `ToolDefinition` | [The steps](../../guides/tools.md#the-steps) (step 6) | [declare-a-tool-idempotent.test.ts](../../../typescript/packages/tools/test/usage/declare-a-tool-idempotent.test.ts) |
| Retry an idempotent tool after a transient failure, with the same idempotency key | `retrying`, `RetryPolicy`, `defineTool` | none | [retry-an-idempotent-tool.test.ts](../../../typescript/packages/tools/test/usage/retry-an-idempotent-tool.test.ts) |
| Plan a long run with a todo list, and see two lists sent in one reply denied (added in M13 T8) | `todoTool` | [Keep a todo list](../../guides/tools.md#keep-a-todo-list) | [plan-a-long-run-with-a-todo-list.test.ts](../../../typescript/packages/tools/test/usage/plan-a-long-run-with-a-todo-list.test.ts) |
| Delegate a task to a subagent whose approval surfaces in the parent's run and whose usage the parent counts (added in M13 T9) | `agentTool`, `AgentToolOptions` | [Delegate a task to a subagent](../../guides/tools.md#delegate-a-task-to-a-subagent) | [delegate-a-task-to-a-subagent.test.ts](../../../typescript/packages/tools/test/usage/delegate-a-task-to-a-subagent.test.ts) |
| Fix a tool definition that `defineTool` refuses | `defineTool` | none | [fix-a-refused-tool-definition.test.ts](../../../typescript/packages/tools/test/usage/fix-a-refused-tool-definition.test.ts) |

**Export coverage** (`check-usage`): `@lugos/tools .: 7/7 used, 0 excluded, 0 missing`. [exclusions.json](../../../typescript/packages/tools/test/usage/exclusions.json) is therefore empty.

## Pre-existing tests and their decisions

Before M10: 19 tests in 4 files (plus the helper `test/support/runs.ts`). After the writer (T3): 27 tests in 11 files (19 usage, 8 internal). After the challenge answer (T4): **25 tests in 9 files, all usage tests; no internal test is left.**

Since `44883bc` the Node run resolves every `@lugos/*` entry point to its `src/` file, so the usage tests count toward the coverage of `packages/tools/src/**`. The internal tests the writer had kept only as coverage carriers were therefore deleted in T4, after each guarantee they alone guarded had moved into a usage test (challenge C8). Coverage of `packages/tools/src` from the usage tests alone (Node 22, `vitest --coverage`): `schema.ts` 100 % lines, 93.3 % branches; `truncation.ts` 100 %, 100 %; `define-tool.ts` 100 % lines, 95 % branches (thresholds: 90 % lines, 85 % branches).

| Pre-existing test | Decision | Reason | Faults it caught (baseline) | Caught now by |
|---|---|---|---|---|
| `acceptance/define-tool.test.ts` FR-TL1 | rewritten | imported `src/`; now two usage tests through a real agent, asserting the whole tool the model receives (name, description, input schema; challenge C1) | input-schema-uses-output-form, input-schema-wrong-draft, input-schema-not-validated; also ch-description-replaced-by-name | define-a-tool-from-a-schema (both FR-TL1 tests) |
| `acceptance` FR-TL2 | rewritten | usage format; now also checks the refused value never reaches the model | output-invalid-wrong-code | validate-what-a-tool-returns (FR-TL2), report-a-tool-failure-to-the-model |
| `acceptance` FR-TL3 | rewritten | usage format, through an agent run with a context | injected-timeout-signal-ignored, timeout-waits-for-execute, timeout-does-not-abort-tool-signal, run-abort-not-forwarded-to-timed-tool, timeout-wrong-error-code | bound-a-tool-call-in-time |
| `acceptance` FR-TL4 | rewritten | usage format, sweep of caps through an agent | original-bytes-counts-utf16-units, preview-splits-surrogate-pair, truncation-ignores-escape-cost | cap-the-size-of-a-tool-result (FR-TL4) |
| `acceptance` FR-TL5 | rewritten, split | two user tasks: a validator without JSON Schema form, and a cap below the minimum | schema-without-json-schema-throws-plain-error, max-result-bytes-minimum-off-by-one, minimum-result-bytes-too-small | bring-your-own-json-schema (FR-TL5), fix-a-refused-tool-definition (FR-TL5) |
| `acceptance` FR-TL6 | rewritten | usage format, same type assertions | input-schema-not-validated | define-a-tool-from-a-schema (FR-TL6 carries the ID; the fault is caught by the FR-TL1 tests) |
| `acceptance` FR-RV1 | rewritten | usage format; the coded error's message is longer than the cap of 64 bytes, so the test shows it passes the cap whole (challenge C2) | output-invalid-wrong-code, tool-error-checked-by-output-schema | report-a-tool-failure-to-the-model (FR-RV1) |
| `acceptance` FR-IK2 | rewritten | usage format, from a shared `ToolDefinition`; `idempotent: false` shown to stay `false` (C4) | idempotent-true-dropped | declare-a-tool-idempotent (FR-IK2) |
| `unit/entry-point.test.ts` "exports defineTool and nothing else" | deleted | caught no fault and carried no criterion; the public surface is guarded by the `api/` snapshot and by `check-usage` (5/5 exports used) | none | n/a |
| `unit/define-tool.test.ts` "passes effect, needsApproval and the input validator through" | deleted (T4) | coverage carrier only | input-schema-not-validated; ch-effect-forced-read, ch-approval-predicate-becomes-true | define-a-tool-from-a-schema, ask-approval-before-a-tool-call |
| `unit` "takes an explicit { schema, validate } as given" | deleted (T4) | coverage carrier only | schema-pair-validator-dropped | bring-your-own-json-schema |
| `unit` "returns a coded error from execute unchanged, past the output schema and the cap" | merged | into FR-RV1, whose coded error now exceeds the cap (C2 corrected the merge, which had lost the "past the cap" case) | max-result-bytes-minimum-off-by-one, tool-error-checked-by-output-schema; ch-tool-error-truncated-by-cap | report-a-tool-failure-to-the-model (FR-RV1) |
| `unit` "returns the validated output, and a result within the cap or without JSON text as is" | deleted (T4) | coverage carrier only | max-result-bytes-minimum-off-by-one, output-validated-value-dropped | validate-what-a-tool-returns, cap-the-size-of-a-tool-result |
| `unit` "returns a value that settles before the default timeout" | deleted (T4) | replaced by a usage test of the default timer that actually fires (C3) | none | bound-a-tool-call-in-time ("timeoutMs without timeoutSignal") |
| `unit` "returns tool_timeout when the tool rejects on its timed-out signal…" | deleted (T4) | the same case as a tool that passes its signal to a slow service | injected-timeout-signal-ignored, timeout-wrong-error-code | bound-a-tool-call-in-time |
| `unit` "rethrows a failure that is not a timeout, with or without timeoutMs" | deleted (T4) | it was the only guard of "a run abort is not reported as tool_timeout" (C8): a run abort is not observable through an agent (the run ends `aborted` and discards the tool result either way), so the usage test calls the tool's `execute` directly with a `ToolContext` | run-abort-not-forwarded-to-timed-tool; ch-run-abort-reported-as-timeout, ch-thrown-error-reported-as-timeout | bound-a-tool-call-in-time ("a timed tool tested on its own", and the `tool_failed` test) |
| `unit` "refuses a non-positive timeoutMs, a fractional maxResultBytes and a schema with no JSON form" | deleted (T4) | the converter that gives no JSON object moved to a usage test (C8) | schema-converter-failure-throws-plain-error, input-schema-uses-output-form, timeout-zero-accepted, max-result-bytes-fraction-accepted; ch-input-schema-not-plain-json | fix-a-refused-tool-definition |
| `unit/truncation.test.ts` "fixes the minimum cap at the empty replacement…" | merged | the value 64 is a public promise, shown by fix-a-refused-tool-definition (64 accepted, 63 refused) | minimum-result-bytes-too-small | fix-a-refused-tool-definition (FR-TL5) |
| `unit/truncation.test.ts` "keeps the longest well-formed prefix…" | deleted (T4) | coverage carrier only; the FR-TL4 usage sweep (caps 64 to 139 over four texts) checks the same properties | minimum-result-bytes-too-small, original-bytes-counts-utf16-units, preview-splits-surrogate-pair, truncation-ignores-escape-cost, preview-not-longest | cap-the-size-of-a-tool-result (FR-TL4), fix-a-refused-tool-definition |

Criterion IDs: FR-TL1 to FR-TL6, FR-RV1 and FR-IK2 moved from `test/acceptance/define-tool.test.ts` to the usage tests named above; `check-criteria` stays green. The evidence paths of the Standard Schema and JSON Schema rows of [docs/standards.md](../../standards.md) now name the usage tests that replace it; the "synchronous or asynchronous" `validate` of the Standard Schema row is shown by validate-what-a-tool-returns (C5).

Usage tests added in T4 (challenge [tools.challenge.md](tools.challenge.md)): in bound-a-tool-call-in-time, a tool that passes its signal to a slow service, the default timer, and a timed tool tested on its own under an abort; in validate-what-a-tool-returns, an output schema whose `execute` returns nothing (C6) and an asynchronous output validator (C5); in fix-a-refused-tool-definition, a converter that gives no JSON object (C8) and the tool's name in the `maxResultBytes` error (C7).

## T5 minimality

The minimality report flagged two usage tests that catch no fault alone, cover no export alone and carry no recorded reason (FR-USE5). After T5: **23 usage tests in 9 files** (25 before), and no tools row is flagged in the regenerated report.

| Flagged test | Decision | Evidence |
|---|---|---|
| bound-a-tool-call-in-time: "a tool that passes its signal on to a slow service…" | deleted | No fault catches it alone. Its assertions (`tool_timeout`, the run goes on) are the FR-TL3 test's. Its one distinct path, `execute` rejecting on the timed-out signal, cannot be observed: the time limit settles the race first. A planted fault that never returns `tool_timeout` from the rejection path (`if (false) return timedOut()`) fails no test, so no `min-` fault was added. The guide's `search_books` still shows a tool that passes its signal on. |
| validate-what-a-tool-returns: "an output schema that trims and defaults its value…" | merged | Merged into the asynchronous-validator test, now "output schemas that transform the value, a zod schema that trims and defaults or a hand-written validator whose validate is asynchronous…". All assertions are kept; output-validated-value-dropped and ch-async-output-validator-not-awaited are still caught. |

Faults ([tools.final.json](tools.final.json), catalogue of 44 with the challenger's faults): 43 caught, 1 survived (the equivalent mutant). Every fault caught in main's `tools.final.json` is still caught.

## Fault report

Baseline: 23 caught, 7 survived. Final ([tools.writer.json](tools.writer.json)): 29 caught, 1 survived. Every fault caught in the baseline is caught in the final suite (FR-USE4). The challenger's own 14 faults (in [tools.challenge.md](tools.challenge.md)): 6 caught by the T3 suite, **14 caught** by the final suite.

| Baseline survivor | Final | Caught by, or disposition |
|---|---|---|
| already-fired-timeout-hangs | caught | bound-a-tool-call-in-time: a timeout signal that has already fired |
| timed-tool-context-dropped | caught | bound-a-tool-call-in-time: `execute` reads `ctx.context` and `ctx.idempotencyKey` under `timeoutMs` |
| output-invalid-leaks-value | caught | validate-what-a-tool-returns (FR-TL2): the next model request does not contain the refused value |
| truncation-counts-utf16-units | caught | cap-the-size-of-a-tool-result: text short in characters but over the cap in UTF-8 bytes |
| truncation-at-exact-cap | caught | cap-the-size-of-a-tool-result: a result of exactly 64 bytes is returned unchanged |
| needs-approval-true-dropped | caught | ask-approval-before-a-tool-call: `needsApproval: true` interrupts the run |
| undefined-result-with-cap-crashes | survived | **equivalent mutant.** The fault calls `utf8Length(undefined)`, which is `new TextEncoder().encode(undefined)`: the encoder's argument defaults to `''`, so it returns 0 bytes and `0 > maxResultBytes` is false for every valid cap (at least 64). The behaviour is the same, so no test can catch it; cap-the-size-of-a-tool-result covers the case (a capped tool that returns nothing). Recorded here only; the catalogue is left unchanged. |

## Defects found in `src/`

None.

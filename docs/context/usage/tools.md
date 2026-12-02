# Usage registry: `@lugos/tools` (M10, D-1)

The usage tests of `@lugos/tools` live in [packages/tools/test/usage/](../../../packages/tools/test/usage/). Each file is a complete offline program for one user task; it imports lugos only through `@lugos/*` entry points and runs with `@lugos/testing`'s `fakeModel`. Fault reports: [tools.baseline.json](tools.baseline.json) (the suite before M10) and [tools.writer.json](tools.writer.json) (the suite below), both from the catalogue [scripts/faults/tools.json](../../../scripts/faults/tools.json).

## User tasks

| User task | Exports used | Guide section | Usage test |
|---|---|---|---|
| Define a tool from a schema: the model sees its JSON Schema, only valid input reaches `execute`, and `execute` is typed | `defineTool` | [A complete program](../../guides/tools.md#a-complete-program) | [define-a-tool-from-a-schema.test.ts](../../../packages/tools/test/usage/define-a-tool-from-a-schema.test.ts) |
| Bring your own JSON Schema with any Standard Schema validator | `defineTool`, `ToolInputSchema`, `ToolValidator` | none | [bring-your-own-json-schema.test.ts](../../../packages/tools/test/usage/bring-your-own-json-schema.test.ts) |
| Validate what a tool returns | `defineTool` | [The steps](../../guides/tools.md#the-steps) | [validate-what-a-tool-returns.test.ts](../../../packages/tools/test/usage/validate-what-a-tool-returns.test.ts) |
| Report an expected failure to the model with a code | `defineTool` (with `toolError`, `isToolError` from `@lugos/core`) | [Failure cases](../../guides/tools.md#failure-cases) | [report-a-tool-failure-to-the-model.test.ts](../../../packages/tools/test/usage/report-a-tool-failure-to-the-model.test.ts) |
| Bound a tool call in time, deterministically in tests | `defineTool` | [Failure cases](../../guides/tools.md#failure-cases) | [bound-a-tool-call-in-time.test.ts](../../../packages/tools/test/usage/bound-a-tool-call-in-time.test.ts) |
| Cap the size of a tool result and recognise a truncated one | `defineTool`, `TruncatedResult` | [Failure cases](../../guides/tools.md#failure-cases) | [cap-the-size-of-a-tool-result.test.ts](../../../packages/tools/test/usage/cap-the-size-of-a-tool-result.test.ts) |
| Ask approval before a tool call (`needsApproval` true or a predicate) | `defineTool` | [A complete program](../../guides/tools.md#a-complete-program) | [ask-approval-before-a-tool-call.test.ts](../../../packages/tools/test/usage/ask-approval-before-a-tool-call.test.ts) |
| Declare a tool idempotent, from a shared definition | `defineTool`, `ToolDefinition` | [The steps](../../guides/tools.md#the-steps) (step 6) | [declare-a-tool-idempotent.test.ts](../../../packages/tools/test/usage/declare-a-tool-idempotent.test.ts) |
| Fix a tool definition that `defineTool` refuses | `defineTool` | none | [fix-a-refused-tool-definition.test.ts](../../../packages/tools/test/usage/fix-a-refused-tool-definition.test.ts) |

**Export coverage** (`check-usage`): `@lugos/tools .: 5/5 used, 0 excluded, 0 missing`. [exclusions.json](../../../packages/tools/test/usage/exclusions.json) is therefore empty.

## Pre-existing tests and their decisions

Before M10: 19 tests in 4 files (plus the helper `test/support/runs.ts`). After: 27 tests in 11 files, of which 19 usage tests in 9 files and 8 internal tests in 2 files.

The two internal files stay because the usage tests import `dist/`, which the Node coverage thresholds of `vitest.config.ts` (90 % lines, 85 % branches over `packages/tools/src/**`) do not measure: without them, `@lugos/tools` would drop under its per-package threshold (G-2).

| Pre-existing test | Decision | Reason | Faults it caught (baseline) | Caught now by |
|---|---|---|---|---|
| `acceptance/define-tool.test.ts` FR-TL1 | rewritten | imported `src/`; now two usage tests through a real agent | input-schema-uses-output-form, input-schema-wrong-draft, input-schema-not-validated | define-a-tool-from-a-schema (both FR-TL1 tests) |
| `acceptance` FR-TL2 | rewritten | usage format; now also checks the refused value never reaches the model | output-invalid-wrong-code | validate-what-a-tool-returns (FR-TL2), report-a-tool-failure-to-the-model |
| `acceptance` FR-TL3 | rewritten | usage format, through an agent run with a context | injected-timeout-signal-ignored, timeout-waits-for-execute, timeout-does-not-abort-tool-signal, run-abort-not-forwarded-to-timed-tool, timeout-wrong-error-code | bound-a-tool-call-in-time (FR-TL3 and the two other tests) |
| `acceptance` FR-TL4 | rewritten | usage format, sweep of caps through an agent | original-bytes-counts-utf16-units, preview-splits-surrogate-pair, truncation-ignores-escape-cost | cap-the-size-of-a-tool-result (FR-TL4), truncation unit test |
| `acceptance` FR-TL5 | rewritten, split | two user tasks: a validator without JSON Schema form, and a cap below the minimum | schema-without-json-schema-throws-plain-error, max-result-bytes-minimum-off-by-one, minimum-result-bytes-too-small | bring-your-own-json-schema (FR-TL5), fix-a-refused-tool-definition (FR-TL5) |
| `acceptance` FR-TL6 | rewritten | usage format, same type assertions | input-schema-not-validated | define-a-tool-from-a-schema (FR-TL6 carries the ID; the fault is caught by the FR-TL1 tests) |
| `acceptance` FR-RV1 | rewritten | usage format; the tools also carry a size cap | output-invalid-wrong-code, tool-error-checked-by-output-schema | report-a-tool-failure-to-the-model (FR-RV1) |
| `acceptance` FR-IK2 | rewritten | usage format, from a shared `ToolDefinition` | idempotent-true-dropped | declare-a-tool-idempotent (FR-IK2) |
| `unit/entry-point.test.ts` "exports defineTool and nothing else" | deleted | caught no fault and carried no criterion; the public surface is guarded by the `api/` snapshot and by `check-usage` (5/5 exports used) | none | n/a |
| `unit/define-tool.test.ts` "passes effect, needsApproval and the input validator through" | kept (internal) | Node coverage of `src/` | input-schema-not-validated | same test, and define-a-tool-from-a-schema |
| `unit` "takes an explicit { schema, validate } as given" | kept (internal) | Node coverage of `src/domain/schema.ts` | schema-pair-validator-dropped | same test, and bring-your-own-json-schema |
| `unit` "returns a coded error from execute unchanged, past the output schema and the cap" | merged | the same behaviour, output schema and cap included, is the FR-RV1 usage test | max-result-bytes-minimum-off-by-one, tool-error-checked-by-output-schema | report-a-tool-failure-to-the-model (FR-RV1) |
| `unit` "returns the validated output, and a result within the cap or without JSON text as is" | kept (internal) | Node coverage of the `undefined` branch of the cap | max-result-bytes-minimum-off-by-one, output-validated-value-dropped | same test, validate-what-a-tool-returns, cap-the-size-of-a-tool-result |
| `unit` "returns a value that settles before the default timeout" | kept (internal) | Node coverage of the system-timer path (no injected signal) | none | n/a |
| `unit` "returns tool_timeout when the tool rejects on its timed-out signal…" | kept (internal) | Node coverage of the rejected-on-timeout branch | injected-timeout-signal-ignored, timeout-wrong-error-code | same test, bound-a-tool-call-in-time |
| `unit` "rethrows a failure that is not a timeout, with or without timeoutMs" | kept (internal) | Node coverage of the rethrow branches | run-abort-not-forwarded-to-timed-tool | same test, bound-a-tool-call-in-time (FR-TL3) |
| `unit` "refuses a non-positive timeoutMs, a fractional maxResultBytes and a schema with no JSON form" | kept (internal) | Node coverage; also the only test of a converter that returns a non-object (`toJSON` giving an array) | schema-converter-failure-throws-plain-error, input-schema-uses-output-form, timeout-zero-accepted, max-result-bytes-fraction-accepted | same test, fix-a-refused-tool-definition |
| `unit/truncation.test.ts` "fixes the minimum cap at the empty replacement…" | merged | the value 64 is a public promise, now shown by fix-a-refused-tool-definition (64 accepted, 63 refused) | minimum-result-bytes-too-small | fix-a-refused-tool-definition (FR-TL5), truncation unit test |
| `unit/truncation.test.ts` "keeps the longest well-formed prefix…" | kept (internal) | Node coverage of `src/domain/truncation.ts`; its `wellFormed` helper is now inline, so `test/support/runs.ts` is deleted | minimum-result-bytes-too-small, original-bytes-counts-utf16-units, preview-splits-surrogate-pair, truncation-ignores-escape-cost, preview-not-longest | same test, cap-the-size-of-a-tool-result (FR-TL4) |

Criterion IDs: FR-TL1 to FR-TL6, FR-RV1 and FR-IK2 moved from `test/acceptance/define-tool.test.ts` to the usage tests named above; `check-criteria` stays green. The evidence paths of the Standard Schema and JSON Schema rows of [docs/standards.md](../../standards.md) now name the usage tests that replace it.

## Fault report

Baseline: 23 caught, 7 survived. Final ([tools.writer.json](tools.writer.json)): 29 caught, 1 survived. Every fault caught in the baseline is caught in the final suite (FR-USE4).

| Baseline survivor | Final | Caught by, or disposition |
|---|---|---|
| already-fired-timeout-hangs | caught | bound-a-tool-call-in-time: a timeout signal that has already fired |
| timed-tool-context-dropped | caught | bound-a-tool-call-in-time: `execute` reads `ctx.context` and `ctx.idempotencyKey` under `timeoutMs` |
| output-invalid-leaks-value | caught | validate-what-a-tool-returns (FR-TL2): the next model request does not contain the refused value |
| truncation-counts-utf16-units | caught | cap-the-size-of-a-tool-result: text short in characters but over the cap in UTF-8 bytes |
| truncation-at-exact-cap | caught | cap-the-size-of-a-tool-result: a result of exactly 64 bytes is returned unchanged |
| needs-approval-true-dropped | caught | ask-approval-before-a-tool-call: `needsApproval: true` interrupts the run |
| undefined-result-with-cap-crashes | survived | **equivalent mutant.** The fault calls `utf8Length(undefined)`, which is `new TextEncoder().encode(undefined)`: the encoder's argument defaults to `''`, so it returns 0 bytes and `0 > maxResultBytes` is false for every valid cap (at least 64). The behaviour is the same, so no test can catch it; cap-the-size-of-a-tool-result and the internal test "returns … a result without JSON text as is" both cover the case. The catalogue entry should be dropped or replaced (reported to T2's owner, not edited here). |

## Defects found in `src/`

None.

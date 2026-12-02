# Challenge report: `@lugos/tools` usage suite (M10 T4)

Challenger of the writer's suite at `44a06af` (branch `m10/tools`). Everything below was rerun by the challenger in the pinned Bun image (`oven/bun:1.4.5-slim`, `--network=none`) and with `scripts/ci-local.sh test-node`; no test, source or registry was edited.

## Summary

- **Replay of the catalogue** (`scripts/faults/tools.json`, 30 faults): 29 caught, 1 survived, identical to [tools.writer.json](tools.writer.json) fault by fault, failing tests included. Every fault caught in [tools.baseline.json](tools.baseline.json) is still caught: **no FR-USE4 violation on the catalogue.** The one survivor, `undefined-result-with-cap-crashes`, is an equivalent mutant as the registry says (`new TextEncoder().encode(undefined).length` is `0`, checked on Node).
- **Challenger faults:** 14 planted, **6 caught, 8 survived** on the current suite. Run on the pre-M10 suite (`67d009e`, in an overlay copy of the tree), the same 14 give 8 caught: **two faults the deleted tests caught now survive** (C1, C2). That breaks G-1 as written ("every fault it caught is still caught"), even though neither fault is in the catalogue.
- `check-usage`: `@lugos/tools .: 5/5 used, 0 excluded, 0 missing` (true). `check-criteria`: green; FR-TL1 to FR-TL6, FR-RV1 and FR-IK2 are still carried. `bun test packages/tools/test`: 27 pass. `tsc -p packages/tools/tsconfig.test.json` and `biome ci`: clean. `test-node`: exit 0.
- Registry counts are true (19 tests in 4 files before; 27 in 11 after, 19 usage tests in 9 files plus 8 internal tests in 2 files). README links the usage tests (FR-USE8). No vendor or framework name in the new public text; glossary words are respected (*tool call*, *model call*).
- No regression test of a fixed defect was lost: the only tools fix (`d5bbee2`, judge finding F3: sweep the cap over four texts) is kept and widened (caps 64 to 139 instead of 100 to 123). No `lugos-xxx` id appears in the deleted tests.

## Challenger faults

| ID | File | Guarantee | Current suite | Pre-M10 suite |
|---|---|---|---|---|
| ch-description-replaced-by-name | runtime/define-tool.ts | The model sees the tool's description as written | **survived** | caught (FR-TL1) |
| ch-effect-forced-read | runtime/define-tool.ts | `effect` passes through unchanged | caught | caught |
| ch-approval-predicate-becomes-true | runtime/define-tool.ts | `needsApproval` may be a predicate | caught | caught |
| ch-async-output-validator-not-awaited | runtime/define-tool.ts | `output` accepts any Standard Schema, asynchronous `validate` included | **survived** | survived |
| ch-output-schema-skipped-for-nothing | runtime/define-tool.ts | A tool that returns nothing while its output schema requires a value gets `output_invalid` | **survived** | survived |
| ch-thrown-error-reported-as-timeout | runtime/define-tool.ts | A timed tool that throws gives `tool_failed`, not `tool_timeout` | caught | caught |
| ch-run-abort-reported-as-timeout | runtime/define-tool.ts | A run abort is not reported as `tool_timeout` | caught (internal test only) | caught |
| ch-timeout-signal-given-seconds | runtime/define-tool.ts | `timeoutSignal` receives milliseconds | caught | caught |
| ch-timeout-applies-only-with-injected-signal | runtime/define-tool.ts | `timeoutMs` alone bounds a tool call with the default `AbortSignal.timeout` | **survived** | survived |
| ch-system-timeout-in-seconds | runtime/define-tool.ts | The default timer fires after `timeoutMs` milliseconds | **survived** | survived |
| ch-input-schema-not-plain-json | domain/schema.ts | `inputSchema` is plain JSON data; a converter that gives no JSON object is refused | caught (internal test only) | caught |
| ch-max-result-bytes-error-unnamed | runtime/define-tool.ts | The `maxResultBytes` `LugosConfigError` names the tool | **survived** | survived |
| ch-idempotent-false-becomes-true | runtime/define-tool.ts | `idempotent` passes through unchanged; `false` stays `false` | **survived** | survived |
| ch-tool-error-truncated-by-cap | runtime/define-tool.ts | A `toolError` passes unchanged past the size cap (FR-RV1, README `execute` row) | **survived** | caught (unit test merged away) |

The exact `find`/`replace` texts and failing tests are in the JSON block at the end.

## Findings

### C1 (blocking): the FR-TL1 rewrite no longer checks the description the model sees

- Evidence: the pre-M10 FR-TL1 test asserted `expect(model.requests[0]?.tools).toEqual([{ name: 'plan', description: 'Plans a trip.', inputSchema: inputForm }])` (`git show 67d009e:packages/tools/test/acceptance/define-tool.test.ts`, lines 45-47). The usage test checks only `sent?.name` and a subset of `sent?.inputSchema` (`packages/tools/test/usage/define-a-tool-from-a-schema.test.ts:55-62`). `ch-description-replaced-by-name` (`description,` replaced by `description: name,`) is caught by the pre-M10 suite and survives now.
- G-1: the deleted test caught a fault the final suite misses; the registry row "rewritten … define-a-tool-from-a-schema (both FR-TL1 tests)" hides it.
- Expected change: in the first FR-TL1 usage test, assert the whole tool the model receives, for instance `expect(model.requests[0]?.tools).toEqual([{ name: 'plan_trip', description: 'Plan a trip to a city.', inputSchema: planTrip.inputSchema }])`, keeping the `$schema` and `required` checks. Then record the fault in the registry.

### C2 (blocking): the merge into FR-RV1 lost "past the size cap"

- Evidence: the deleted unit test "returns a coded error from execute unchanged, past the output schema and the cap" used `toolError('tool_failed', 'x'.repeat(200))` with `maxResultBytes: 64`, so the error exceeded the cap. The FR-RV1 usage test that replaces it (`packages/tools/test/usage/report-a-tool-failure-to-the-model.test.ts:22,25`) uses `'The catalogue is down.'`, whose JSON text is 56 bytes, under the cap of 64: the cap never applies. `ch-tool-error-truncated-by-cap` (a `toolError` over the cap is truncated) is caught by the pre-M10 suite and survives now.
- G-1 violation, and the registry's reason for the merge, "the same behaviour, output schema and cap included, is the FR-RV1 usage test" (`docs/context/usage/tools.md`, row `unit` "returns a coded error…"), is false.
- Expected change: give the coded error in the FR-RV1 usage test a message longer than the cap (and say so in a comment, as the guide's reader would not guess it), so the test shows that the model receives it whole; correct the registry row and add the fault to the catalogue or the registry.

### C3 (should-fix): the default timer, the path every application uses, has no test that a timeout fires

- Evidence: every usage test with `timeoutMs` injects `timeoutSignal`; the only test without it, the internal "returns a value that settles before the default timeout" (`packages/tools/test/unit/define-tool.test.ts:67-70`), checks only that a fast tool is not timed out. `ch-timeout-applies-only-with-injected-signal` (no timeout at all unless `timeoutSignal` is given) and `ch-system-timeout-in-seconds` (`AbortSignal.timeout(ms * 1000)`) both survive. The README example and the guide's `search_books` use `timeoutMs` without `timeoutSignal`.
- Expected change: one usage test in `bound-a-tool-call-in-time.test.ts` with `timeoutMs: 10`, no `timeoutSignal`, and an `execute` that never settles, expecting `tool_timeout`. Its outcome does not depend on timing (the work never settles), and it kills both faults (the second exceeds the test timeout).

### C4 (should-fix): `idempotent: false` is not shown to stay `false`

- Evidence: FR-IK2 (`packages/tools/test/usage/declare-a-tool-idempotent.test.ts:21-24`) checks `true` and absent only. `ch-idempotent-false-becomes-true` survives: a tool declared non-idempotent would be executed again after an unknown outcome in a durable run, the one case the README warns about.
- Expected change: add `expect(defineTool({ ...notify, idempotent: false }).idempotent).toBe(false)` to the same test (the name can stay; or extend its *given*).

### C5 (should-fix): no test uses an asynchronous output validator, while `docs/standards.md` now cites the tools usage tests for "synchronous or asynchronous"

- Evidence: `ch-async-output-validator-not-awaited` survives (it also survived before M10). The Standard Schema row of `docs/standards.md`, changed in `9194757`, lists `validate-what-a-tool-returns.test.ts` and the other tools usage tests as evidence for "`~standard.validate`, synchronous or asynchronous"; all of them use synchronous zod schemas.
- Expected change: in `validate-what-a-tool-returns.test.ts`, one tool whose output validator is asynchronous (a hand-written Standard Schema whose `validate` returns a promise, as `bring-your-own-json-schema.test.ts` writes one), showing both the validated value and `output_invalid`.

### C6 (should-fix): "a tool that returns nothing" is shown with a cap but not with an output schema

- Evidence: `ch-output-schema-skipped-for-nothing` (`if (output && value !== undefined)`) survives: a tool with an output schema that forgets to return sends `null` to the model instead of `output_invalid`, against FR-TL2 and guide step 2.
- Expected change: in the FR-TL2 test or the trim/default test, a tool with an output schema whose `execute` returns `undefined`, expecting `output_invalid`.

### C7 (nit): only the `timeoutMs` error is shown to name the tool

- Evidence: `fix-a-refused-tool-definition.test.ts:29` checks `/find_events/` for `timeoutMs`; `ch-max-result-bytes-error-unnamed` survives. The file's task is to find and fix the broken definition at startup, where the tool's name matters most.
- Expected change: add `.toThrow(/find_events/)` for the `maxResultBytes: 63` case.

### C8 (nit): two guarantees are guarded only by internal tests the registry keeps "for Node coverage"

- Evidence: `ch-run-abort-reported-as-timeout` is caught only by the internal "rethrows a failure that is not a timeout…" test, and `ch-input-schema-not-plain-json` only by the internal "refuses a non-positive timeoutMs…" test (its converter returning `{ toJSON: () => [] }`). The registry gives coverage as the reason to keep the first; the second row does mention the converter.
- Expected change: record in the registry (FR-USE5 reasons) that the first test is also the only guard of "a run abort is not reported as `tool_timeout`", so a later rationalisation does not delete it for coverage reasons alone.

### C9 (nit): the FR-TL3 test can pass its second signal check vacuously

- Evidence: `bound-a-tool-call-in-time.test.ts:81,98,111,119`: `toolSignal` is shared by both scenarios and is already aborted after the first, so `expect(toolSignal?.aborted).toBe(true)` at line 119 passes even if `held`'s `execute` never runs.
- Expected change: a separate variable (or reset to `undefined`) for the run-abort scenario.

### C10 (nit): `define-a-tool-from-a-schema.test.ts` couples its tests through module state

- Evidence: `received` and `planTrip` are module-level (lines 16-26) and each test resets `received.length = 0`; a reader copying one test gets a program that depends on the others' order. The guide-like "complete program" reading suffers.
- Expected change: build the tool and its `received` array inside each test, or in a small factory in the same file.

### C11 (nit): names and README line

- The internal test "returns tool_timeout when the tool rejects on its timed-out signal, or the signal was already aborted" (`unit/define-tool.test.ts:72`) runs one case, not two.
- The README's usage-tests line (`packages/tools/README.md:7`) lists six of the nine tasks; bring your own JSON Schema, report a failure to the model and declare a tool idempotent are missing.
- The approval usage test stops at the pause; approving and resuming (guide steps 5 and 6) is shown only by the guide's runnable block. Acceptable, since the mechanism belongs to `@lugos/core` and `@lugos/hitl`, but the file's header could point to the guide for the resume.

### C12 (nit): coverage margin and the "90 % lines" claim

- Evidence (`test-node`): `tools/src/runtime` is 90 % of **statements**, 94.87 % of lines and 87.5 % of branches; `tools/src/domain` 96.77 % of lines, 90.9 % of branches. The thresholds (90 % lines, 85 % branches) hold; the claim "src/runtime at exactly 90 % lines" mixes statements and lines. `define-tool.ts:98-99` (the `output_invalid` return) and `schema.ts:25` (the no-JSON-Schema throw) are no longer covered on Node: they run only through `dist/` in the usage tests. Not a G-2 breach (the thresholds did not move), but the branch margin is 2.5 points.

## Commands

```sh
IMG='docker.io/oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643'
# Replay of the catalogue
podman run --rm --network=none -e NO_COLOR -v "$PWD:/app:Z" -v "$SCRATCH:/out:z" -w /app "$IMG" \
  sh -c 'bun scripts/build.ts && bun scripts/faults.ts tools --out /out/tools.challenge-faults.json'
# Challenger faults: the catalogue below copied over scripts/faults/tools.json, run, then
# `git checkout scripts/faults/tools.json` (tree clean afterwards)
# Same faults on the pre-M10 tests: an overlay mount (-v "$PWD:/app:O"), test/ replaced by
# `git archive 67d009e packages/tools/test`, nothing written back to the tree
scripts/ci-local.sh test-node   # exit 0
bun scripts/check-usage.ts      # @lugos/tools .: 5/5 used, 0 excluded, 0 missing
bun scripts/check-criteria.ts   # green
```

## Challenger fault catalogue and outcomes

```json
[
  {
    "id": "ch-description-replaced-by-name",
    "file": "packages/tools/src/runtime/define-tool.ts",
    "find": "    description,\n    inputSchema: schema,",
    "replace": "    description: name,\n    inputSchema: schema,",
    "guarantee": "The model sees the tool's description as written in the definition (README: defineTool returns a core Tool from the definition).",
    "outcome": "survived",
    "outcomeOnPreM10Suite": "caught",
    "failures": []
  },
  {
    "id": "ch-effect-forced-read",
    "file": "packages/tools/src/runtime/define-tool.ts",
    "find": "    validate,\n    effect,\n",
    "replace": "    validate,\n    effect: 'read' as Effect,\n",
    "guarantee": "effect passes through unchanged (README API table), so a write tool's approval request carries effect 'write'.",
    "outcome": "caught",
    "outcomeOnPreM10Suite": "caught",
    "failures": [
      "ask approval before a tool call > given a write tool whose needsApproval is true or a predicate, when the model calls it, then the run pauses with an approval request only when the predicate says so",
      "defineTool > passes effect, needsApproval and the input validator through to the core tool"
    ]
  },
  {
    "id": "ch-approval-predicate-becomes-true",
    "file": "packages/tools/src/runtime/define-tool.ts",
    "find": "{ needsApproval })",
    "replace": "{ needsApproval: Boolean(needsApproval) })",
    "guarantee": "needsApproval may be a predicate that asks only when the input calls for it (guide step 4).",
    "outcome": "caught",
    "outcomeOnPreM10Suite": "caught",
    "failures": [
      "ask approval before a tool call > given a write tool whose needsApproval is true or a predicate, when the model calls it, then the run pauses with an approval request only when the predicate says so",
      "defineTool > passes effect, needsApproval and the input validator through to the core tool"
    ]
  },
  {
    "id": "ch-async-output-validator-not-awaited",
    "file": "packages/tools/src/runtime/define-tool.ts",
    "find": "const checked = await output['~standard'].validate(value)",
    "replace": "const checked = output['~standard'].validate(value) as Awaited<ReturnType<NonNullable<typeof output>['~standard']['validate']>>",
    "guarantee": "output accepts any Standard Schema (README: ToolValidator, any Standard Schema), including one whose validate is asynchronous.",
    "outcome": "survived",
    "outcomeOnPreM10Suite": "survived",
    "failures": []
  },
  {
    "id": "ch-output-schema-skipped-for-nothing",
    "file": "packages/tools/src/runtime/define-tool.ts",
    "find": "      if (output) {",
    "replace": "      if (output && value !== undefined) {",
    "guarantee": "A value the output schema refuses, nothing included, becomes output_invalid (FR-TL2, guide step 2).",
    "outcome": "survived",
    "outcomeOnPreM10Suite": "survived",
    "failures": []
  },
  {
    "id": "ch-thrown-error-reported-as-timeout",
    "file": "packages/tools/src/runtime/define-tool.ts",
    "find": "if (timer.aborted && !ctx.signal.aborted) return timedOut()",
    "replace": "if (!ctx.signal.aborted) return timedOut()",
    "guarantee": "A timed tool that throws before its time limit gives tool_failed, not tool_timeout (guide: tool_failed means execute threw).",
    "outcome": "caught",
    "outcomeOnPreM10Suite": "caught",
    "failures": [
      "bound a tool call in time > given tools with timeoutMs that answer in time or throw, when the model calls them, then it receives the value, computed with the whole tool context, and a tool_failed error result, not tool_timeout",
      "defineTool > rethrows a failure that is not a timeout, with or without timeoutMs"
    ]
  },
  {
    "id": "ch-run-abort-reported-as-timeout",
    "file": "packages/tools/src/runtime/define-tool.ts",
    "find": "if (timer.aborted && !ctx.signal.aborted) return timedOut()",
    "replace": "if (timer.aborted || ctx.signal.aborted) return timedOut()",
    "guarantee": "A run abort is not a tool timeout: a tool that rejects on the run's abort is not reported as tool_timeout (FR-TL3, README timeoutMs row).",
    "outcome": "caught",
    "outcomeOnPreM10Suite": "caught",
    "failures": [
      "defineTool > rethrows a failure that is not a timeout, with or without timeoutMs"
    ]
  },
  {
    "id": "ch-timeout-signal-given-seconds",
    "file": "packages/tools/src/runtime/define-tool.ts",
    "find": "const timer = timeoutSignal(timeoutMs)",
    "replace": "const timer = timeoutSignal(timeoutMs / 1000)",
    "guarantee": "timeoutSignal receives timeoutMs in milliseconds (README: the signal timeoutSignal(timeoutMs) returns).",
    "outcome": "caught",
    "outcomeOnPreM10Suite": "caught",
    "failures": [
      "bound a tool call in time > given tools with timeoutMs that answer in time or throw, when the model calls them, then it receives the value, computed with the whole tool context, and a tool_failed error result, not tool_timeout"
    ]
  },
  {
    "id": "ch-timeout-applies-only-with-injected-signal",
    "file": "packages/tools/src/runtime/define-tool.ts",
    "find": "if (timeoutMs === undefined) return definition.execute(input, ctx)",
    "replace": "if (timeoutMs === undefined || definition.timeoutSignal === undefined) return definition.execute(input, ctx)",
    "guarantee": "timeoutMs alone bounds a tool call with the default AbortSignal.timeout (README timeoutMs row: default AbortSignal.timeout).",
    "outcome": "survived",
    "outcomeOnPreM10Suite": "survived",
    "failures": []
  },
  {
    "id": "ch-system-timeout-in-seconds",
    "file": "packages/tools/src/runtime/define-tool.ts",
    "find": "AbortSignal.timeout(ms)",
    "replace": "AbortSignal.timeout(ms * 1000)",
    "guarantee": "The default timer fires after timeoutMs milliseconds, not seconds.",
    "outcome": "survived",
    "outcomeOnPreM10Suite": "survived",
    "failures": []
  },
  {
    "id": "ch-input-schema-not-plain-json",
    "file": "packages/tools/src/domain/schema.ts",
    "find": "converted = JSON.parse(\n      JSON.stringify(input['~standard'].jsonSchema.input({ target: 'draft-2020-12' })),\n    )",
    "replace": "converted = input['~standard'].jsonSchema.input({ target: 'draft-2020-12' })",
    "guarantee": "inputSchema is plain JSON data (JSON-safe across boundaries; packages/AGENTS.md), and a converter that gives no JSON object is refused with LugosConfigError.",
    "outcome": "caught",
    "outcomeOnPreM10Suite": "caught",
    "failures": [
      "defineTool > refuses a non-positive timeoutMs, a fractional maxResultBytes and a schema with no JSON form"
    ]
  },
  {
    "id": "ch-max-result-bytes-error-unnamed",
    "file": "packages/tools/src/runtime/define-tool.ts",
    "find": "`maxResultBytes of ${name} must be",
    "replace": "`maxResultBytes must be",
    "guarantee": "The LugosConfigError for a bad maxResultBytes names the tool, as the timeoutMs one does, so the broken definition is found at startup.",
    "outcome": "survived",
    "outcomeOnPreM10Suite": "survived",
    "failures": []
  },
  {
    "id": "ch-idempotent-false-becomes-true",
    "file": "packages/tools/src/runtime/define-tool.ts",
    "find": "...(idempotent === undefined ? {} : { idempotent })",
    "replace": "...(idempotent === undefined ? {} : { idempotent: true })",
    "guarantee": "idempotent passes through unchanged (README): a tool declared idempotent: false is never re-executed on an unknown outcome of a durable run.",
    "outcome": "survived",
    "outcomeOnPreM10Suite": "survived",
    "failures": []
  },
  {
    "id": "ch-tool-error-truncated-by-cap",
    "file": "packages/tools/src/runtime/define-tool.ts",
    "find": "if (isToolError(value)) return value",
    "replace": "if (isToolError(value) && (maxResultBytes === undefined || utf8Length(JSON.stringify(value)) <= maxResultBytes)) return value",
    "guarantee": "A toolError from execute passes unchanged past the output schema and the size cap (README execute row, FR-RV1): a long coded error is not truncated nor checked by the output schema.",
    "outcome": "survived",
    "outcomeOnPreM10Suite": "caught",
    "failures": []
  }
]
```

## Answer

Writer's single round, after merging main (`44883bc`: the Node run resolves `@lugos/*` to `src/`). Tests in `19e32fc`; registry, fault report and this answer in the next commit. The catalogue still gives 29 caught and 1 survived (the equivalent mutant), with every baseline catch kept. The challenger's 14 faults, rerun on the final suite: **14 caught**.

| Finding | Answer |
|---|---|
| C1 | Fixed (`19e32fc`): the first FR-TL1 test of `define-a-tool-from-a-schema` asserts `model.requests[0].tools` equals `[{ name, description, inputSchema }]` and keeps the `$schema` and `required` checks. Catches ch-description-replaced-by-name. |
| C2 | Fixed (`19e32fc`): the FR-RV1 coded error's message is longer than the 64-byte cap, with a comment saying why. Catches ch-tool-error-truncated-by-cap. The registry row of the merge is corrected. |
| C3 | Fixed (`19e32fc`): `bound-a-tool-call-in-time` "given timeoutMs without timeoutSignal…" uses `timeoutMs: 10` and work that never settles. Catches ch-timeout-applies-only-with-injected-signal and ch-system-timeout-in-seconds. |
| C4 | Fixed (`19e32fc`): FR-IK2 also checks that `idempotent: false` stays `false`. Catches ch-idempotent-false-becomes-true. |
| C5 | Fixed (`19e32fc`): `validate-what-a-tool-returns` has a hand-written output validator whose `validate` is asynchronous, showing both the validated value and `output_invalid`. Catches ch-async-output-validator-not-awaited. |
| C6 | Fixed (`19e32fc`): `validate-what-a-tool-returns` has a tool with an output schema whose `execute` returns nothing, and expects `output_invalid`. Catches ch-output-schema-skipped-for-nothing. |
| C7 | Fixed (`19e32fc`): the `maxResultBytes: 63` case also expects `/find_events/`. Catches ch-max-result-bytes-error-unnamed. |
| C8 | Fixed (`19e32fc`), going further than asked: the internal tests are deleted, since the usage tests now carry Node coverage, and both guarantees moved into usage tests. "A run abort is not a timeout" cannot be observed through an agent: a probe run gives the same events and `aborted` with or without the fault. So the usage test calls the tool's `execute` directly with a `ToolContext` ("a timed tool tested on its own"). The converter whose JSON Schema form is not a JSON object is now in `fix-a-refused-tool-definition`. Both faults are caught. |
| C9 | Fixed (`19e32fc`): the run-abort scenario uses its own `heldSignal`. |
| C10 | Fixed (`19e32fc`): `planTripTool()` builds the tool and its `received` array in each test. |
| C11 | Fixed (`19e32fc`): the misnamed internal test is deleted with the others. The README line lists all nine tasks. The approval test's header points to the guide's step 5 for approving and resuming. |
| C12 | Fixed. The claim is corrected and the margin is gone: coverage of `packages/tools/src` from the usage tests alone is `define-tool.ts` 100 % lines and 95 % branches, `schema.ts` 100 % and 93.3 %, `truncation.ts` 100 % and 100 %. |

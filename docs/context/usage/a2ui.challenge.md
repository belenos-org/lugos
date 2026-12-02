# Challenge: the `@lugos/a2ui` usage suite (M10 T4)

Challenger's report on the suite of commits `d7589fa..5ecd02b` (branch `m10/a2ui`). The writer answers once; this file is not edited by the writer.

## Summary

- **Catalogue replay:** 43 faults, 43 caught, 0 survived. Every fault caught in [a2ui.baseline.json](a2ui.baseline.json) is still caught (G-1 and FR-USE4 hold), and every fault's failing tests are exactly those of [a2ui.writer.json](a2ui.writer.json).
- **Challenger faults:** 13 planted, 4 caught, 9 survived. Only 1 of the 13 is caught by a usage test; 3 more are caught only by the oracle or the internal tests.
- **Guards:** `check-criteria` M3 28/28; `check-usage` `@lugos/a2ui .: 10/10 used, 0 excluded, 0 missing`; `check-standards` 0 violations; `tsc -p packages/a2ui/tsconfig.test.json` and `biome ci packages/a2ui` clean; Node 22 coverage passes (`a2ui/src/domain` 99.04 % lines, 94.02 % branches; `a2ui/src/runtime` 100 %). No deleted test carried an issue id; `denyNetwork` is kept in FR-UI4; the oracle conformance suite is kept unchanged.
- **Findings:** 0 blocking, 6 should-fix (C1 to C6), 4 nits (C7 to C10).

## Replay of the catalogue

Command, in the pinned Bun image: `bun scripts/build.ts && bun scripts/faults.ts a2ui --out <scratchpad>/a2ui.challenge-faults.json`. Result: `faults: a2ui: 43 fault(s): 43 caught, 0 survived, 0 build error(s), 0 error(s)`.

- Faults caught in the baseline and survived now: **none**.
- Failing tests per fault, compared with `a2ui.writer.json`: identical for all 43.
- Faults caught by no usage test: `envelope-accepts-theme` and `binding-accepts-path-key` (FR-UI2 oracle test only), as the registry says. See C3.
- Registry counts checked: before 13 tests (1 + 2 + 1 + 3 + 4 + 2), after 18 (10 usage, 2 oracle, 6 internal); the minimality figures (FR-UI4 7, shipped catalogue 1, FR-UI2 2, rule table 2, valid surface 1, two errors 1, FR-UI3 1) match the writer's report.

## Challenger faults

Run with the fault runner, the catalogue below placed in `scripts/faults/a2ui.json`, then restored with `git checkout`. "Caught by" classifies the failing tests: *usage* (`test/usage/`), *oracle* (`acceptance/messages.oracle.test.ts`), *internal* (`test/internal/`).

| Id | File | Guarantee | Outcome | Caught by |
|---|---|---|---|---|
| `ch-integer-accepts-fraction` | `domain/messages.ts` | a property of `type: 'integer'` refuses `1.5` | survived | — |
| `ch-identifier-accepts-leading-digit` | `domain/json.ts` | an id starting with a digit is `VALIDATION_FAILED` | survived | — |
| `ch-identifier-ascii-only` | `domain/json.ts` | a non-ASCII UAX #31 id is valid | caught | oracle, internal |
| `ch-depth-limit-raised` | `domain/json.ts` | a value nested more than 64 levels is an error | survived | — |
| `ch-surface-id-optional` | `domain/common-types.ts` | a `createSurface` without `surfaceId` is `VALIDATION_FAILED` | survived | — |
| `ch-non-finite-number-accepted` | `domain/json.ts` | `Infinity` or `NaN` inside a payload is not JSON, an error | survived | — |
| `ch-class-instance-accepted` | `domain/json.ts` | a `Date` (non-plain object) inside a payload is an error | survived | — |
| `ch-object-type-accepts-array` | `domain/messages.ts` | `type: 'object'` refuses an array | caught | usage (FR-UI3) |
| `ch-enum-by-identity` | `domain/messages.ts` | `enum` compares by value, also objects | survived | — |
| `ch-accessibility-label-refuses-binding` | `domain/common-types.ts` | `@accessibility.label` accepts a `{ "@path" }` binding | survived | — |
| `ch-root-issue-without-pointer` | `runtime/carriers.ts` | an issue about the whole value starts with `/` | caught | internal |
| `ch-metadata-open` | `domain/common-types.ts` | `@metadata` holds only `extensions` | survived | — |
| `ch-user-message-refuses-binding` | `domain/common-types.ts` | an action's `userMessage` accepts a binding | caught | oracle, internal |

Each surviving behaviour was checked on the clean build: `{ n: 1.5 }` against `type: 'integer'` gives `expected integer`; a `createSurface` without `surfaceId` gives `/0/createSurface/surfaceId`; `dataModel: { x: Infinity }` and `dataModel: { x: new Date(0) }` give `/0/createSurface/dataModel/x`; `@metadata: { other: 1 }` gives `unknown property other`. A `dataModel` nested 60 levels is accepted and 61 refused: the bound counts from the tool output `{ a2ui_operations }`, also for `checkMessages`.

## Findings

### C1 (should-fix): the schema-subset task leaves `type` and `enum` by value undocumented

Evidence: `describe-properties-with-the-schema-subset.test.ts:283` covers `const`, `enum` of strings, `oneOf` and `$ref`, but no `type` value other than through other tests, and no `enum` of objects. `ch-integer-accepts-fraction` and `ch-enum-by-identity` survive the whole suite. The README's *Supported scope* lists `type` first; the old internal test title (`internal/messages.test.ts:78`, "compares constants and enums by value") promises enums by value but asserts only `const`.

Expected change: in the schema-subset usage test, add a property of `type: 'integer'` (`2` valid, `1.5` refused) and one with `enum: [{ w: 1, h: 2 }]` matched by `{ h: 2, w: 1 }`. Rename the internal test or make it assert enums too.

### C2 (should-fix): no usage test shows an invalid component id

Evidence: `check-a-surface-before-rendering.test.ts:104-201`, the rule table, has no case for an id outside `^[\p{XID_Start}_][\p{XID_Continue}]*$`; `identifier-accepts-hyphen` is caught only through the extension key `trace-id` (line 122), which shares the regular expression. `ch-identifier-accepts-leading-digit` survives everything; `ch-identifier-ascii-only` is caught only by the oracle and internal tests. The README states the id rule under *Integrity*.

Expected change: add a rule-table case `{ id: '1st', component: 'Text', ... }` (`VALIDATION_FAILED`, path `.../id`), and use one non-ASCII id (for example `café`) in the valid surface of line 68.

### C3 (should-fix): the envelope test misses three mistakes a user makes

Evidence: `check-a-surface-before-rendering.test.ts:219-238` checks two messages, a string, a wrong `version`, another `catalogId`, a missing `createSurface` and a `createSurface` with only `surfaceId`. `ch-surface-id-optional` survives (README: "a `createSurface` holding a `surfaceId`"). `envelope-accepts-theme` and `binding-accepts-path-key` are caught only by the oracle test. The registry (`a2ui.md:65`) argues a usage test "would show them only by planting protocol details a user does not write"; but `theme` is a field of A2UI's `createSurface` that lugos refuses (`docs/standards.md`, A2UI row), and `{ path }` is the binding form of earlier A2UI drafts, both mistakes a user porting a surface writes.

Expected change: add three envelope or rule cases: a `createSurface` without `surfaceId` (path `/0/createSurface/surfaceId`), one with `theme` (path `/0/createSurface/theme`), and a `Text` whose `text` is `{ path: '/title' }`. Update the registry's remark.

### C4 (should-fix): values that are not JSON inside a payload, and the depth bound, are untested

Evidence: the FR-UI3 hostile list (`let-the-model-repair-an-invalid-interface.test.ts:340-353`) holds `NaN` only at the top, where the envelope refuses it anyway, and a 100 000-level value, so `ch-non-finite-number-accepted`, `ch-class-instance-accepted` and `ch-depth-limit-raised` (64 raised to 1000) all survive. A render that puts `new Date()` or a computed `Infinity` in `dataModel` is a realistic bug; the README and guide promise "a value nested more than 64 levels deep … is an error".

Expected change: in FR-UI3 (or the check-a-surface usage test), add a surface whose `dataModel` holds `Infinity` and one whose `dataModel` holds a `Date`, each refused with the path of the value; and pin the bound with a `dataModel` nested at the limit (accepted) and one level deeper (refused), with a comment saying that depth counts from the tool output `{ a2ui_operations }`.

### C5 (should-fix): the repair program teaches the pattern the README rules out

Evidence: `let-the-model-repair-an-invalid-interface.test.ts:362-370`: the tool's input is the surface itself and `execute: (input) => input`, so the model writes the component tree. The README's *Non-goals* say "No dynamic generation pattern: the model fills the application's blocks, it does not write component trees", and the guide's step 2 says "The model never writes the component tree". The test's title (line 334) says the model "sends invalid blocks then valid ones", which it does not. The pattern is inherited from the deleted `acceptance/payload.test.ts`, but this file is now the copyable program for the task.

Expected change: give the tool a blocks input (for example `{ tone: string, text: string }`) and a pure render, and plant the error through a block the catalogue refuses (a `tone` outside the catalogue's `enum`), so `output_invalid` names `.../tone` and the model repairs the block. Keep the FR-UI3 name and its hostile values.

### C6 (should-fix): the registry's claim on the internal tests is not true

Evidence: `a2ui.md:38` says every case of `test/internal/` "a usage test also documents". Not so: `ch-root-issue-without-pointer` (the `/: ` issue for the whole value, `internal/carriers.test.ts:21`) is caught by the internal test alone; the non-object component entry (`'text'`, `internal/messages.test.ts:57`) and the exact `{ path: '', message: 'the value cannot be read' }` error (line 97) appear in no usage test. T5 decides the fate of these files on that claim.

Expected change: either move those cases into usage tests (the `/` issue in the two-errors test, a non-object entry in the rule table) or correct the claim and list the internal-only cases.

### C7 (nit): implicit properties are checked only by shape names

Evidence: `ch-accessibility-label-refuses-binding` and `ch-metadata-open` survive the whole suite, oracle included; `ch-user-message-refuses-binding` is caught only by the oracle and internal tests. The valid surface (`check-a-surface-before-rendering.test.ts:68-102`) uses only string labels and messages.

Expected change: in the valid surface, bind `@accessibility.label` and the action's `userMessage` (`{ '@path': ... }`); in the rule table, add `@metadata: { trace: 'x' }` (`VALIDATION_FAILED`, path `.../@metadata/trace`).

### C8 (nit): a runtime assertion that asserts nothing

Evidence: `check-a-surface-before-rendering.test.ts:214-216`: `expect(unknown).toBe('NOT_FOUND')` checks a constant against itself; only the `@ts-expect-error` carries meaning.

Expected change: keep the type check alone, for example `expectTypeOf<'NOT_FOUND'>().not.toMatchTypeOf<A2uiErrorCode>()`.

### C9 (nit): FR-UI5 hand-builds the events it maps

Evidence: `send-only-valid-surfaces-to-the-client.test.ts:473-476` builds `tool.result` events as literals; no usage test maps the events of a real run, as the README's minimal example does, so a reader does not see where those events come from. The README and guide blocks run in `examples/readme-blocks.test.ts`, but they print and do not assert.

Expected change: add (or turn FR-UI5's valid case into) a run of `defineAgent` with `fakeModel`, mapping `agent.run(...)` events through `a2uiActivity`, asserting one activity for the valid call and none for an `output_invalid` call.

### C10 (nit): an ambiguous registry row

Evidence: `a2ui.md:26`, the oracle row, says "19 faults, alone: `envelope-accepts-theme`, `binding-accepts-path-key`". In the baseline the oracle tests alone caught 10 faults; these 2 are the ones they alone catch in the final suite.

Expected change: write "19 faults (10 alone in the baseline; alone now: …)".

## Note on the environment

`scripts/ci-local.sh test-node` failed twice in this worktree with `EACCES` (first on `scripts/build.ts`, then on `node_modules/.bun/.../vitest` and `coverage/.tmp`), an SELinux relabelling clash of the `:Z` mount with containers of other worktrees, not a defect of the suite. The same command run with `--security-opt label=disable` and the same image passed: 164 test files, thresholds met.

## Challenger fault catalogue

```json
[
  {
    "id": "ch-integer-accepts-fraction",
    "file": "packages/a2ui/src/domain/messages.ts",
    "find": "if (type === 'integer') return Number.isInteger(value)",
    "replace": "if (type === 'integer') return typeof value === 'number'",
    "guarantee": "a property of type integer refuses a fractional number (README Supported scope: type)"
  },
  {
    "id": "ch-identifier-accepts-leading-digit",
    "file": "packages/a2ui/src/domain/json.ts",
    "find": "export const IDENTIFIER = /^[\\p{XID_Start}_][\\p{XID_Continue}]*$/u",
    "replace": "export const IDENTIFIER = /^[\\p{XID_Continue}][\\p{XID_Continue}]*$/u",
    "guarantee": "ids match ^[\\p{XID_Start}_][\\p{XID_Continue}]*$: an id starting with a digit (1st) is VALIDATION_FAILED (README Integrity)"
  },
  {
    "id": "ch-identifier-ascii-only",
    "file": "packages/a2ui/src/domain/json.ts",
    "find": "export const IDENTIFIER = /^[\\p{XID_Start}_][\\p{XID_Continue}]*$/u",
    "replace": "export const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/u",
    "guarantee": "ids are UAX #31 identifiers: a non-ASCII id (café) is valid (README Integrity)"
  },
  {
    "id": "ch-depth-limit-raised",
    "file": "packages/a2ui/src/domain/json.ts",
    "find": "export const MAX_DEPTH = 64",
    "replace": "export const MAX_DEPTH = 1000",
    "guarantee": "a value nested more than 64 levels deep is an error (README Bounds; guide Failure cases)"
  },
  {
    "id": "ch-surface-id-optional",
    "file": "packages/a2ui/src/domain/common-types.ts",
    "find": "const create = closed({ ...surface, dataModel: { type: 'object' } }, ...Object.keys(surface))",
    "replace": "const create = closed({ ...surface, dataModel: { type: 'object' } }, 'catalogId', 'components')",
    "guarantee": "a createSurface holds a surfaceId: one without it is VALIDATION_FAILED (README Supported scope)"
  },
  {
    "id": "ch-non-finite-number-accepted",
    "file": "packages/a2ui/src/domain/json.ts",
    "find": "if (typeof value === 'number') return Number.isFinite(value) ? undefined : path",
    "replace": "if (typeof value === 'number') return undefined",
    "guarantee": "a payload holding a value that is not JSON (Infinity, NaN) is an error (checkMessages JSDoc; README never throws whatever the value)"
  },
  {
    "id": "ch-class-instance-accepted",
    "file": "packages/a2ui/src/domain/json.ts",
    "find": "if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) return path",
    "replace": "void prototype",
    "guarantee": "a payload holding a non-plain object (Date, Map, class instance) is not JSON data and is an error"
  },
  {
    "id": "ch-object-type-accepts-array",
    "file": "packages/a2ui/src/domain/messages.ts",
    "find": "return type === 'object' ? isRecord(value) : typeof value === type",
    "replace": "return type === 'object' ? typeof value === 'object' && value !== null : typeof value === type",
    "guarantee": "type object refuses an array, e.g. dataModel: [] or a catalogue property of type object"
  },
  {
    "id": "ch-enum-by-identity",
    "file": "packages/a2ui/src/domain/messages.ts",
    "find": "if (Array.isArray(allowed) && !allowed.some((item) => same(value, item))) {",
    "replace": "if (Array.isArray(allowed) && !allowed.includes(value)) {",
    "guarantee": "enum compares by value: an object or array enum member matches an equal value (README Supported scope: enum)"
  },
  {
    "id": "ch-accessibility-label-refuses-binding",
    "file": "packages/a2ui/src/domain/common-types.ts",
    "find": "    label: DYNAMIC_STRING,",
    "replace": "    label: STRING,",
    "guarantee": "@accessibility.label is a DynamicString: a { \"@path\" } binding is valid"
  },
  {
    "id": "ch-root-issue-without-pointer",
    "file": "packages/a2ui/src/runtime/carriers.ts",
    "find": "message: `${error.path || '/'}: ${error.message}`,",
    "replace": "message: `${error.path}: ${error.message}`,",
    "guarantee": "each a2uiPayload issue's message starts with the JSON Pointer of its place, also for the whole value ('/')"
  },
  {
    "id": "ch-metadata-open",
    "file": "packages/a2ui/src/domain/common-types.ts",
    "find": "'@metadata': closed({ extensions: { type: 'object' } }),",
    "replace": "'@metadata': { type: 'object' },",
    "guarantee": "@metadata holds only extensions: any other key is VALIDATION_FAILED (README Implicit properties)"
  },
  {
    "id": "ch-user-message-refuses-binding",
    "file": "packages/a2ui/src/domain/common-types.ts",
    "find": "const EVENT = closed({ name: STRING, userMessage: DYNAMIC_STRING, context: CONTEXT }, 'name')",
    "replace": "const EVENT = closed({ name: STRING, userMessage: STRING, context: CONTEXT }, 'name')",
    "guarantee": "an Action event's userMessage is a DynamicString: a binding is valid"
  }
]
```

## Answer

The writer's single answer, on the branch after merging main (44883bc: the usage tests now count toward the Node coverage of `src/`). Tests are in commit `30ad57c`; the registry and reports in the next commit. Final suite: 43 of 43 catalogue faults caught, every baseline catch kept; the 13 challenger faults all caught, each by a usage test ([a2ui.challenger-faults.json](a2ui.challenger-faults.json)).

| Finding | Answer |
|---|---|
| C1 | Fixed (`30ad57c`). `describe-properties-with-the-schema-subset` adds `guests: { type: 'integer' }` (`2` valid, `1.5` refused) and `table: { enum: [{ seats: 2, window: true }] }` matched by the same object with its keys swapped. The internal test is deleted. Catches `ch-integer-accepts-fraction` and `ch-enum-by-identity`. |
| C2 | Fixed (`30ad57c`). Rule table case `1st` (`VALIDATION_FAILED` at `.../1/id`); the valid surface holds a `café` component. Catches `ch-identifier-accepts-leading-digit` and, with the oracle, `ch-identifier-ascii-only`. |
| C3 | Fixed (`30ad57c`). Envelope cases: `createSurface` without `surfaceId` and with `theme`; rule table case: a `Text` whose `text` is `{ path: '/title' }`. Catches `ch-surface-id-optional`, `envelope-accepts-theme` and `binding-accepts-path-key`. The registry's remark is corrected. |
| C4 | Fixed (`30ad57c`). A new `check-a-surface` test: `dataModel` holding `8 / 0` and a `Date`, each refused at its place; 60 levels inside `dataModel` accepted, 61 refused at the value 64 levels down, with the comment that the bound counts from the tool output. Catches `ch-non-finite-number-accepted`, `ch-class-instance-accepted` and `ch-depth-limit-raised`. |
| C5 | Fixed (`30ad57c`). The tool's input is a block `{ tone, text }` and `execute` is a pure render; the model first sends `tone: 'loud'`, outside the catalogue's `enum`, so `output_invalid` names `.../components/1/tone`, then repairs the block. The FR-UI3 name and its hostile values are kept. |
| C6 | Fixed (`30ad57c`). The three internal files are deleted; their own cases moved to usage tests: the `/: ` issue for the whole value (two-errors test, catches `ch-root-issue-without-pointer`), an entry that is not a component (rule table) and the exact `the value cannot be read` error (FR-UI3). The registry's claim is rewritten. |
| C7 | Fixed (`30ad57c`). The valid surface binds `@accessibility.label` and the action's `userMessage`; the rule table refuses `@metadata: { trace }`. Catches `ch-accessibility-label-refuses-binding`, `ch-metadata-open` and `ch-user-message-refuses-binding`. |
| C8 | Fixed (`30ad57c`). Replaced by `expectTypeOf<'NOT_FOUND'>().not.toMatchTypeOf<A2uiErrorCode>()`. |
| C9 | Fixed (`30ad57c`). `send-only-valid-surfaces` adds a run of `defineAgent` with `fakeModel` whose events go through `a2uiActivity`: one activity, for the valid tool call only. |
| C10 | Fixed in the registry: "19 faults (10 alone in the baseline)"; each of the 19 is now also caught by a usage test. |

Coverage of `packages/a2ui/src` on Node 22 from the usage tests alone: 100 % lines, 97.7 % branches. Gates: `scripts/ci-local.sh check`, `test-bun` and `test-node` exit 0. No `src/` change is asked by any finding; no open item.

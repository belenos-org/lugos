# M16 — first tests observed red (FR-FU18)

Each capability's first test was written before the code it drives, and run while that code did
not exist yet or was a stub returning an empty value, so that it failed on its own assertion. Each
row is written before the code. The capabilities of FR-FU3 to FR-FU14 and FR-FU19 get their rows
in the table "Capabilities" as their tasks land; `scripts/test/m16-evidence.test.ts` (T13) checks
them.

## Gates (T1)

The pin record, the pin window and the gates that read them (ADR 0020 §1). The gate tests run in
the pinned Bun image (`bun test <file>`); the base is the commit the task started from.

| Criterion | First test | Stub at start | Base | First failing assertion |
|---|---|---|---|---|
| FR-FU2 (the record against git) | `scripts/test/pin-record.test.ts` | `requestsFor`, `captureRecord`, `verifyRecord` of `scripts/lib/pin-record.ts` returning no request, an empty record and no problem | `4481cd03` | `toEqual` on the captured record's `files`: `{}` against the SHA-256 of the nine planted identities; then `[]` against the wrong-blob problem; then `not.toEqual([])` on empty `git cat-file --batch` output |
| FR-FU0 | `scripts/test/pin-window.test.ts` (the six `FR-FU0:` cases) | `checkReference` of `scripts/lib/pin.ts` returning `[]`, and no `conformance/unpinned.json` | `4481cd03` | `toBeGreaterThan(0)` on the real window's entries: `0`; `toEqual` on the package above its target: `[]` against `packages/core: 11 non-test lines, above its size target of 10 …`; likewise for each unlisted change, the stale listing, the uncited decision and the missing `AMENDED` row; `toBe(13)` on the M17 rows: `0` |
| FR-FU1 | `scripts/test/pin-window.test.ts` (`FR-FU1:`) | `buildPinnedSuite` of `scripts/conformance/spec-suite.ts` delegating to `buildSpecSuite` (the generator before T1) | `4481cd03` | `toEqual` on the suite: `files` 3 against 2 (the listed new file present) and the listed changed file's new `template` entry against its committed `each` entry |
| FR-FU2 (the pin files agree) | `scripts/test/pin-window.test.ts` (the two `FR-FU2:` cases) | `checkPinAgreement` of `scripts/lib/pin.ts` returning `[]` | `4481cd03` | `toEqual` on the planted `PIN` naming another commit: `[]` against `scripts/conformance/fixtures.ts: names the pin beef456, but conformance/pin.json names cafe123`; the scan of the gate tests: `[]` against `m15-evidence.test.ts`, `spec-suite.test.ts` and `runs.test.ts`, which named the pin outside a title |
| FR-GOV1's amendment table | `scripts/test/pin-window.test.ts` (`the amendment table of FR-GOV1`) | `checkAmendedHashes` of `scripts/lib/frozen.ts` returning `[]` | `4481cd03` | `toEqual` on a changed, unlisted core file: `[]` against `packages/core/src/a.ts: differs from its recorded hash and the amendment table does not list it` |

## Gates (T10)

The six frozen references of `lugos-602` (FR-FU16), run as the T1 gates are. The case was written
first and run with the six files unchanged; its last assertion was also observed alone (the two
direct checks disabled for that run, then restored), so that the scan of every reference source is
seen to catch the six.

| Criterion | First test | Stub at start | Base | First failing assertion |
|---|---|---|---|---|
| FR-FU16 | `scripts/test/layout.test.ts` (`FR-FU16:`) | none: the six files at the base, with their pre-M17 URLs and comments | `aa901650` | `toContain` on `describe-properties-with-the-schema-subset.test.ts`: no `// https://github.com/belenos-org/lugos/tree/main/typescript/packages/a2ui/README.md#supported-scope` line (it named `blob/main/packages/a2ui/README.md`); the scan alone: `toEqual([])` against the six, the four `blob/main/packages/…` URLs and the two `packages/AGENTS.md` comments |

## Capabilities

| Capability | Criterion | Language | First test | Snapshot | Missing at start | Base | First failing assertion |
|---|---|---|---|---|---|---|---|
| Elysia resume refusals reported (`approvals.onRefusal`) | FR-FU8 | TypeScript | `typescript/packages/elysia/test/acceptance/refusals.test.ts` (`FR-FU8:`) | `typescript/api/elysia.d.ts` (`LugosApprovals.onRefusal`) | `onRefusal` absent from `LugosApprovals` and never called; no option check | `aa901650` | `toEqual` on the reported refusals: `[]` against the seven pre-desk refusals (404, 404, 400, 400, 403, 403, 409, each with `actor`, `requestIds` and `runId` when one run is known); with the hook called, `toThrow` on the plugin built with `onRefusal: 'audit'`: the plugin was built, no `LugosConfigError` |
| A failing `onRefusal` answers 500 | FR-FU9 | TypeScript | `typescript/packages/elysia/test/acceptance/refusals.test.ts` (`FR-FU9:`) | `typescript/api/elysia.d.ts` (`LugosApprovals.onRefusal`) | `onRefusal` never called | `aa901650` | `toBe(500)` on the resume refused by `canAnswer` with a throwing `onRefusal`: received 403 |
| AG-UI releases a resumed run's claim when no work can have happened | FR-FU6 | TypeScript | `typescript/packages/ag-ui/test/acceptance/claim-release.test.ts` (`FR-FU6:`) | `api/ag-ui.d.ts` (the `release` doc of `AguiResume`; no new element) | no release once the run started (the handler before T4) | `aa901650` | `toEqual` on the log of a resume whose run emits `run.started` then `run.error`: `["run.started", "run.error"]` against `["run.started", "run.error", "released"]` |
| AG-UI keeps the claim of a non-durable resume that approved a tool call, and of a run that made progress | FR-FU7 | TypeScript | `typescript/packages/ag-ui/test/acceptance/claim-release.test.ts` (`FR-FU7:`) | none | the durable-or-no-approved-tool condition, with the minimal code that turned FR-FU6 green (release on any `run.error` right after `run.started`) | `aa901650` | `toEqual` on the log of a non-durable resume that approved `publish`, refused before its first pull: `["run.started", "run.error", "released"]` against `["run.started", "run.error"]` |
| `redact` on the evaluation event | FR-FU10 | TypeScript | `typescript/packages/otel/test/acceptance/evaluation-redact.test.ts` | `typescript/api/otel.d.ts` (`options.redact`) | the `redact` option of `evaluationEvent` (an unknown option, ignored) | `aa901650` | `toStrictEqual` on the event with `content: 'event'` and `redact`: `gen_ai.evaluation.explanation` was `"The answer repeats the customer address jane@example.com."` against `"… [email]."` |
| `redact` on the evaluation event | FR-FU10 | Python | `python/otel/tests/acceptance/test_evaluation_redact.py` | `python/api/otel.pyi` (`redact=`) | the `redact` keyword of `evaluation_event`, accepted and ignored | `aa901650` | `assertEqual` on the attributes with `content="event"` and `redact`: `'… jane@example.com.'` against `'… [email].'` |
| `redact` on the evaluation event | FR-FU10 | Rust | `rust/otel/tests/acceptance_evaluation_redact.rs` | `rust/api/otel.txt` (`EvaluationEventOptions`) | `EvaluationEventOptions` and the new `evaluation_event` signature, `redact` ignored | `aa901650` | `assert_eq!` on the attributes with `EvaluationContent::Event` and `redact`: `"… jane@example.com."` against `"… [email]."` |
| `memoryVectorPort().listDocuments` (T7) | FR-FU11 | TypeScript | `typescript/packages/testing/test/usage/list-the-documents-of-a-memory-vector-port.test.ts` (the three `FR-FU11:` cases) | `typescript/api/testing.d.ts` (`ListableVectorPortShape`, `memoryVectorPort(): ListableVectorPortShape`) | `ListableVectorPortShape` declared and `listDocuments` a stub answering `{ items: [] }` | `aa901650` | `toEqual` on the first page: `[]` against `B`, `a` with their fingerprints (and against `a`, `b` in the deletion case); `rejects.toThrow(LugosConfigError)` on limit 0: the promise resolved |
| `listableVectorPortContract` (T7) | FR-FU12 | TypeScript | `typescript/packages/testing/test/contracts/listable-vector-port-cases.test.ts` (`FR-FU12:`) | `typescript/api/testing.d.ts` (`listableVectorPortContract`, `ListableVectorPortShape` from `@lugos/testing/contracts`) | `listableVectorPortContract` a stub answering `[]` | `aa901650` | `toBeGreaterThanOrEqual(6)` on the number of cases: `0` (as first written; the test now asserts the four cases with `toHaveLength(4)`) |
| `ListableVectorPort` (T7) | FR-FU12 | TypeScript | `typescript/packages/rag/test/usage/check-a-listable-vector-store-with-the-contract.test.ts` (`FR-FU12:`) | `typescript/api/rag.d.ts` (`ListableVectorPort`) | `ListableVectorPort` declared (a type, nothing at run time), and the contract still the stub above | `aa901650` | `toBeGreaterThanOrEqual(6)` on the number of cases run against the adapter: `0` (as first written; now `toHaveLength(4)`) |

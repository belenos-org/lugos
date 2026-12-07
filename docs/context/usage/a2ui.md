# Usage registry: `@lugos/a2ui` (M10 T3 and T4, D-1)

The usage tests of `@lugos/a2ui` live in [packages/a2ui/test/usage/](../../../typescript/packages/a2ui/test/usage/). Each file is one user task and a complete offline program that imports lugos only through `@lugos/*`. The fault catalogue is [scripts/faults/a2ui.json](../../../scripts/faults/a2ui.json) (43 faults); the baseline report is [a2ui.baseline.json](a2ui.baseline.json), the report on the final suite [a2ui.writer.json](a2ui.writer.json). The challenge of T4 is [a2ui.challenge.md](a2ui.challenge.md); its 13 faults, run on the final suite, are in [a2ui.challenger-faults.json](a2ui.challenger-faults.json).

## User tasks

| User task | Exports used | Guide or README section | Usage test |
|---|---|---|---|
| Read the application's closed catalogue at start-up, and learn why one is refused | `readCatalog`, `Catalog`, `CatalogComponent`, `checkMessages` | [guide, Failure cases](../../guides/a2ui.md#failure-cases) | [read-a-closed-catalogue.test.ts](../../../typescript/packages/a2ui/test/usage/read-a-closed-catalogue.test.ts) |
| Describe a component's properties with the supported schema subset (`type`, `const`, `enum`, `oneOf`, local `$ref`) | `readCatalog`, `checkMessages` | [README, Supported scope](../../../typescript/packages/a2ui/README.md#supported-scope) | [describe-properties-with-the-schema-subset.test.ts](../../../typescript/packages/a2ui/test/usage/describe-properties-with-the-schema-subset.test.ts) |
| Check A2UI messages before a renderer sees them, and read the errors | `checkMessages`, `A2uiError`, `A2uiErrorCode`, `readCatalog` | [guide, Failure cases](../../guides/a2ui.md#failure-cases) | [check-a-surface-before-rendering.test.ts](../../../typescript/packages/a2ui/test/usage/check-a-surface-before-rendering.test.ts) |
| Make an invalid interface go back to the model as `output_invalid`, so it repairs the block it filled | `a2uiPayload`, `A2uiPayload`, `checkMessages`, `readCatalog` | [guide, A complete program](../../guides/a2ui.md#a-complete-program) | [let-the-model-repair-an-invalid-interface.test.ts](../../../typescript/packages/a2ui/test/usage/let-the-model-repair-an-invalid-interface.test.ts) |
| Turn the surfaces of tool results, in a run's events, into client activities, so only valid ones reach the client | `a2uiActivity`, `A2uiActivity`, `a2uiPayload`, `readCatalog` | [guide, A complete program](../../guides/a2ui.md#a-complete-program); [README, Minimal example](../../../typescript/packages/a2ui/README.md#minimal-example) | [send-only-valid-surfaces-to-the-client.test.ts](../../../typescript/packages/a2ui/test/usage/send-only-valid-surfaces-to-the-client.test.ts) |

Export coverage (`check-usage`): `@lugos/a2ui .: 10/10 used, 0 excluded, 0 missing`. [exclusions.json](../../../typescript/packages/a2ui/test/usage/exclusions.json) is empty: every export is used.

## Pre-existing tests and their decisions

Faults are the ids of the catalogue. "Now caught by" names the final tests that fail under the same fault (from [a2ui.writer.json](a2ui.writer.json)).

| File › test | Decision | Reason | Faults it caught (baseline) | Now caught by |
|---|---|---|---|---|
| `acceptance/catalog.test.ts` › FR-UI4 | Rewritten | Same cases and the same criterion name, written as an application's catalogue instead of edits of the shared fixture | the 7 `catalog-accepts-*`/`catalog-defaults-*` faults, `catalog-skips-ref-check`, `catalog-skips-keywords-inside-properties`, `catalog-error-omits-place` | `read-a-closed-catalogue` › FR-UI4 (and the malformed-documents test for the last three) |
| `acceptance/payload.test.ts` › FR-UI3 | Rewritten | Same hostile values, the same repair run and the same `max_steps` run, on a catalogue the reader sees; the criterion name is kept | `dynamic-string-rejects-binding`, `action-context-rejects-numbers`, `child-list-loses-child-references`, `empty-operations-accepted`, `payload-issue-message-without-path` | `let-the-model-repair` › FR-UI3 and the two-errors test; `check-a-surface` (binding and context faults, also the FR-UI1/FR-UI2 oracle tests) |
| `acceptance/payload.test.ts` › FR-UI5 | Rewritten | Same assertions and criterion name; adds an unknown component (`Script`) that must not reach the client | `dynamic-string-rejects-binding`, `action-context-rejects-numbers`, `child-list-loses-child-references`, `unknown-component-accepted`, `activity-message-id-without-prefix` | `send-only-valid-surfaces` › FR-UI5; the oracle tests and `check-a-surface` for the first four |
| `acceptance/messages.oracle.test.ts` › FR-UI1, FR-UI2 | Kept | Standards conformance suite against the A2UI oracle (G-2); it imports the oracle, which defines globals, so it stays in an `*.oracle.test.ts` file with the shared fixture `test/support/catalog.ts` | 19 faults (10 alone in the baseline) | itself, and now a usage test for each of the 19 |
| `unit/catalog.test.ts` › resolves `$ref`s into the document's own `$defs` | Merged | A user task (a shared shape in `$defs`), now part of the catalogue an application ships | `envelope-requires-data-model`, `check-messages-path-keeps-envelope-prefix` | `read-a-closed-catalogue` › first test (and five others) |
| `unit/catalog.test.ts` › keeps every component closed, even with `additionalProperties: true` | Merged | Same reason, same test | `catalog-component-open-when-additional-properties-true`, `unknown-property-accepted`, `envelope-requires-data-model`, `check-messages-path-keeps-envelope-prefix` | `read-a-closed-catalogue` › first test; `let-the-model-repair` › two errors; FR-UI2 |
| `unit/catalog.test.ts` › names the place of each malformed document, component or keyword | Rewritten | The place is what a user reads in the error, a public seam: the usage test keeps every case, plus `minLength`, the guide's refused keyword. Kept in T3 as `test/internal/catalog.test.ts` for coverage, deleted in T4 (see below) | `catalog-skips-ref-check`, `catalog-skips-keywords-inside-properties`, `catalog-error-omits-place`, `depth-limit-missing` | `read-a-closed-catalogue` › malformed documents |
| `unit/messages.test.ts` › refuses envelopes that are not exactly one `createSurface` message | Rewritten | Public seam; it is the error a model's malformed list meets first. Adds a wrong `version` and another catalogue's `catalogId` | `envelope-requires-data-model`, `dynamic-string-rejects-binding`, `action-context-rejects-numbers`, `child-list-loses-child-references`, `check-messages-path-keeps-envelope-prefix` | `check-a-surface` › envelope test and the other usage tests; the oracle tests |
| `unit/messages.test.ts` › reports odd components, extension keys and a root that refuses the surface | Merged | Each case became one rule of the `check-a-surface` table (component without id, an entry that is not a component, unknown component, extension key) or the Text-at-the-top case of `let-the-model-repair` and `send-only-valid-surfaces` | `identifier-accepts-hyphen`, `extension-keys-not-checked`, `unknown-component-accepted`, `leaf-orphan-accepted`, `allowed-parents-of-one-ignored`, `root-not-checked-against-surface`, `error-surface-id-is-catalog-id`, and the five shared ones above | `check-a-surface` › rule table; `let-the-model-repair` › two errors; FR-UI5; FR-UI2 |
| `unit/messages.test.ts` › compares constants and enums by value, and needs exactly one matching form | Rewritten | Public seam: a catalogue author's question, now its own user task | `envelope-requires-data-model`, `check-messages-path-keeps-envelope-prefix` | `describe-properties-with-the-schema-subset` |
| `unit/messages.test.ts` › never throws on a value that cannot be read, or on a schema that never ends | Rewritten and merged | The unreadable value joins the FR-UI3 hostile values, with its exact error; the self-referencing `$defs` (the bound on schema work, decision of 30 Nov 03:45) join the schema-subset test | `check-messages-path-keeps-envelope-prefix` | `let-the-model-repair` › FR-UI3; `describe-properties-with-the-schema-subset`; FR-UI2 |
| `unit/entry-point.test.ts` › exports the four functions and nothing else | Deleted | Caught no fault. A new run-time export is a public-API change that the `api/a2ui.d.ts` snapshot shows and `check-usage` fails on until a usage test uses it | none | — |

No pre-existing test was a regression test of a fixed defect. The fixture `test/support/catalog.ts` stays, used by the oracle tests only.

**Internal tests.** In T3 the usage tests loaded `dist/`, so they did not count toward the Node coverage of `packages/a2ui/src/**` (thresholds 90 % lines, 85 % branches), and `test/internal/` (`catalog`, `messages`, and a new `carriers` test) was kept only to hold the thresholds. Since main commit 44883bc, Vitest resolves `@lugos/*` to `src/`, so the usage tests count. In T4 the three internal files were deleted, once their only own cases had moved into usage tests (C6 of the challenge): the `/` place of an issue about the whole value (two-errors test), an entry that is not a component (rule table) and the exact error of an unreadable value (FR-UI3). Coverage of `packages/a2ui/src` on Node 22 from the usage tests alone: 100 % lines, 97.7 % branches, as in the baseline suite.

**Criterion IDs moved.** FR-UI3 and FR-UI5 (from `acceptance/payload.test.ts`) and FR-UI4 (from `acceptance/catalog.test.ts`) are now carried, under the same names, by usage tests. FR-UI1 and FR-UI2 stay in the oracle file. `check-criteria`: M3 28/28 covered.

## Counts

| | Files | Tests |
|---|---|---|
| Before | 6 test files (3 acceptance, 3 unit) and 1 fixture | 13 |
| After T3 | 5 usage files, 1 oracle file, 3 internal files and 1 fixture | 18 (10 usage, 2 oracle, 6 internal) |
| After T4 | 5 usage files, 1 oracle file and 1 fixture | 14 (12 usage, 2 oracle) |

## Faults

Baseline: 38 caught, 5 survived. Final: **43 caught, 0 survived**. Every fault caught in the baseline is caught in the final report (FR-USE4), and every one of the 43 is caught by at least one usage test. The challenger's 13 faults: 4 caught on the T3 suite, **13 caught** on the final suite, each by a usage test.

| Baseline survivor | Disposition |
|---|---|
| `action-event-name-optional` | Caught by `check-a-surface` › rule table (an action event without a name) |
| `accessibility-live-rejects-assertive` | Caught by `check-a-surface` › the valid surface (`live: 'assertive'`) |
| `allowed-children-of-one-ignored` | Caught by `check-a-surface` › rule table (a Button whose only allowed child is Text holds an Icon) |
| `payload-reports-only-first-error` | Caught by `let-the-model-repair` › two errors, one issue each |
| `nesting-errors-pass-as-valid` | Caught by `let-the-model-repair` › Text at the top, and FR-UI5 |

**Minimality (per test, catalogue and challenger faults).** Faults a test alone catches: FR-UI4, 7; rule table, 3 + 2; the shipped catalogue, 1; valid surface, 1 + 1; FR-UI3, 1 + 1; two errors, 1 + 1; non-JSON `dataModel`, 0 + 3; schema subset, 0 + 2; envelope, 0 + 1. Tests with no fault of their own, kept with a reason: FR-UI1, FR-UI2 and FR-UI5 (criteria; FR-UI1 and FR-UI2 are the conformance suite), the run mapped through `a2uiActivity` (the README's pattern, asserted; shares FR-UI5's faults), and the malformed-documents test (the errors a catalogue author meets; shares its faults with FR-UI4).

## Catalogue and `src/` remarks

No defect found in `src/`, and no catalogue entry believed wrong. `envelope-accepts-theme` and `binding-accepts-path-key`, caught only by the oracle in T3, are now caught by usage tests too: `theme` and the `{ path }` binding are mistakes a user porting a surface from A2UI or an earlier draft writes (challenge C3).

## T5 minimality

After merging main (8efc6c3, the catalogue now holding the challenger's faults: 56), the catalogue was run again into [a2ui.final.json](a2ui.final.json): 56 caught, 0 survived, the same failing tests per fault as main's report. `bun scripts/minimality.ts docs/context/usage/a2ui.final.json` lists 14 tests for `a2ui` and **0** with no fault alone, no export alone and no automatic reason; main's `minimality.md` also has no `**none**` row for `a2ui`. No test was renamed, merged or deleted and no fault was added: 14 tests before and after (12 usage, 2 oracle). Two tests catch no fault alone and share their file's exports, with the reasons recorded above: the malformed-documents test of `read-a-closed-catalogue` (the errors a catalogue author meets) and the run mapped through `a2uiActivity` in `send-only-valid-surfaces` (the README's pattern, asserted).

## T6 cold reader

T6 cold reader (`lugos-aj9.6`, FR-USE7): check-a-surface-before-rendering's first test now shows the smallest catalogue (one `Text` with a string `text`, no `allowedParents`, no common types) accepting a surface and refusing a non-string text. Report: [a2ui.final.json](a2ui.final.json), 56 of 56 caught, none lost.

## Judge findings

M10 judgment (`lugos-aj9.7`): **F3 (`messages.ts:30`):** `describe-properties-with-the-schema-subset` now declares a nullable date (`oneOf` string or `type: 'null'`) and asserts that null and a string pass and `0` fails (README, Supported scope: catalogue schemas use `type`). Fault added: `min-null-type-refuses-null`, caught by this test alone. **F8:** two titles over 400 characters are now at most 300, their criterion IDs kept. `src/` unchanged. Report: [a2ui.final.json](a2ui.final.json), 57 of 57 caught, none lost.

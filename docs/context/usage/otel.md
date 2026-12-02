# Usage registry: `@lugos/otel`

M10 deliverable D-1 for `@lugos/otel` (task T3). The fault catalogue is [`scripts/faults/otel.json`](../../../scripts/faults/otel.json) (70 faults); the baseline report, run on the suite before any change, is [`otel.baseline.json`](otel.baseline.json); the report on the final suite is [`otel.writer.json`](otel.writer.json).

## User tasks, exports, guide and usage tests

The entry point `@lugos/otel` exports `tracedAgent`, `TraceOptions` and `GEN_AI_SEMCONV`. All three are used by usage tests; [`exclusions.json`](../../../packages/otel/test/usage/exclusions.json) lists none.

| User task | Exports used | Guide section ([otel.md](../../guides/otel.md)) | Usage test |
|---|---|---|---|
| Trace an agent's runs with my own tracer, nested under my request span | `tracedAgent`, `TraceOptions`, `GEN_AI_SEMCONV` | A complete program; The steps, 1 to 3 and 5 | [`trace-agent-runs.test.ts`](../../../packages/otel/test/usage/trace-agent-runs.test.ts) |
| Tell failed runs and tool calls from stop reasons, across an approval pause, a resume and a crash recovery | `tracedAgent` | Failure cases | [`read-run-outcomes-from-spans.test.ts`](../../../packages/otel/test/usage/read-run-outcomes-from-spans.test.ts) |
| Attach my agent id and a pseudonymous user id to traces | `tracedAgent`, `TraceOptions` | The steps, 4 | [`attach-caller-identity.test.ts`](../../../packages/otel/test/usage/attach-caller-identity.test.ts) |
| Record message content for a backend allowed to hold it (off by default) | `tracedAgent`, `TraceOptions` | The steps, 6 | [`record-message-content.test.ts`](../../../packages/otel/test/usage/record-message-content.test.ts) |
| Use the traced agent wherever an agent goes: iterate, await the result only, break, cancel, serve over AG-UI | `tracedAgent` | The steps, 3 | [`use-a-traced-agent-like-any-agent.test.ts`](../../../packages/otel/test/usage/use-a-traced-agent-like-any-agent.test.ts) |

## Pre-existing tests and their decisions

Faults are the baseline's `caught` entries for the test; "now caught by" names the final suite's tests (usage files abbreviated: *trace*, *outcomes*, *identity*, *content*, *like-any*).

| Test (file, criterion) | Decision | Reason | Faults it caught in the baseline | Now caught by |
|---|---|---|---|---|
| `acceptance/conventions.test.ts`, FR-OT1 | kept | Standards conformance suite against the vendored `semantic-conventions-genai` v0.1.0 fixture (G-2); alone catches `hrtime-nanoseconds-wrong` and `conversation-from-options-ignored` | 31, among them `semconv-version-wrong`, `chat-span-kind-internal`, `parent-ignored`, `start-time-rereads-clock`, `hrtime-nanoseconds-wrong`, `conversation-from-options-ignored` | itself; all but those two also by *trace* or another usage test |
| `acceptance/disabled.test.ts`, FR-OT3 | kept (internal) | Guards an invariant no public seam shows: importing the package and building a traced agent add no `globalThis` key, start no timer and call no `fetch`, observed in a fresh module scope through a dynamic import of `src/` | `traced-agent-renamed` | itself, *trace* (third test: the inner agent run untraced) |
| `unit/fold.test.ts`, FR-OT6 | kept (internal) | The pure fold: every started span ends exactly once over every terminal outcome (including `budget` and a replayed `run.started` without a model), no content in ops unless `content: 'span'`, and purity, which no public seam shows | `input-recorded-by-default`, `run-input-tokens-last-step-only`, `run-output-tokens-add-input`, `recovered-usage-not-counted`, `tool-arguments-recorded-by-default`, `tool-error-type-holds-message`, `tool-result-recorded-by-default`, `resumed-call-no-span`, `run-end-leaves-children-open` | itself, and each also by *outcomes*, *content* or *trace* |
| `acceptance/content.test.ts`, FR-OT4 | merged into *content* | Same task as *content* ("record message content"); its default-off canary half is now the first half of *content*'s FR-OT4 test | `agent-span-name-drops-agent`, `input-recorded-by-default`, `input-messages-missing-in-span-mode`, `tool-arguments-recorded-by-default`, `tool-arguments-left-as-text`, `tool-span-named-after-call-id`, `tool-error-type-holds-message`, `tool-result-recorded-by-default`, `output-messages-missing-in-span-mode`, `content-default-span`, `end-attributes-dropped` | *content* (FR-OT4) for every one; also *fold* and others |
| `acceptance/identity.test.ts`, FR-OT7 | rewritten as *identity* | A user task, written as a program over `@lugos/*` | `agent-span-name-drops-agent`, `agent-name-missing-everywhere`, `chat-span-misses-shared-attributes`, `agent-id-dropped`, `run-attributes-overwrite-lugos`, `run-attributes-dropped`, `tool-span-misses-shared-attributes`, `run-attributes-without-run-options` | *identity* (FR-OT7) for every one |
| `acceptance/identity.test.ts`, FR-PD4 (span half) | moved to *content* | Provider data is content that is never recorded: the same page as the other never-recorded content | none (no catalogue fault targets it) | *content* (FR-PD4) carries the ID |
| `acceptance/outcomes.test.ts`, FR-OT2 | rewritten as *outcomes* | A user task; adds the conversation id across a resume from state alone | 24, e.g. `tool-error-status-unset`, `denied-tool-status-error`, `denied-tool-not-marked`, `resumed-flag-missing`, `interrupt-marks-chat-not-tool`, `stop-reason-other-than-end-is-error`, `run-error-type-is-name`, `run-error-status-unset`, `error-status-on-successful-spans`, `recovered-usage-not-counted` | *outcomes* (FR-OT2) for 22; `run-output-tokens-add-input` by *trace* (and *conventions*, *fold*), `usage-events-not-re-yielded` by *like-any* (and *conventions*) |
| `acceptance/wrapper.test.ts`, FR-OT5 | kept (internal), and its task also written as *like-any* | G-2: usage tests import `dist/`, which the Node coverage of `packages/otel/src/**` does not measure. Without this test the package's branch coverage falls to 80.76 % (threshold 85 %; `runtime/traced.ts` at 59 %); with it, 86.48 % for `runtime/` and the gate passes. *like-any* is the documentation page and adds the caller's abort signal and the second read of the events; it carries no ID, so FR-OT5 stays here | `agent-span-name-drops-agent`, `chat-span-named-after-provider`, `tool-span-named-after-call-id`, `stop-reason-missing`, `end-time-ignores-clock`, `end-attributes-dropped`, `break-does-not-abort`, `break-does-not-drain`, `result-only-not-traced`, `usage-events-not-re-yielded` | itself, and *like-any* for every one |
| `unit/entry-point.test.ts` (no ID) | deleted | Asserted that the two values are exported; every usage test imports them from `@lugos/otel`, and `check-usage` checks the exports | none | (usage tests, `check-usage`) |
| `support/client.ts` | kept | Helper of `wrapper.test.ts`, which stays; *like-any* inlines the AG-UI client | — | — |
| `support/tracing.ts` | trimmed | `memorySavePort` and its imports served only `outcomes.test.ts` | — | — |

Criterion IDs: FR-OT1, FR-OT3, FR-OT5 and FR-OT6 stay in their files; FR-OT2, FR-OT4, FR-OT7 and FR-PD4 moved to the usage tests above. `check-criteria` exits 0.

## Test counts

| | Files | Tests |
|---|---|---|
| Before | 8 (6 acceptance, 2 unit) | 9 |
| After | 9 (3 acceptance, 1 unit, 5 usage) | 14 |

## Fault reports

Baseline: 60 caught, 10 survived. Final: 69 caught, 1 survived. Every fault caught in the baseline is caught in the final suite (FR-USE4).

Newly caught survivors, each by a usage test: `model-id-split-on-last-colon` (*trace*: a model id `ollama:llama3.2:3b`), `estimated-usage-reported` (*trace*: a model that reports no usage), `json-output-not-serialised` (*content*: a structured output), `run-end-parent-before-children` and `run-totals-on-every-span` (*outcomes*: end order, and an interrupted tool span without `lugos.stop_reason`), `caller-signal-replaces-own`, `caller-signal-ignored` and `events-consumed-twice-allowed` (*like-any*), `conversation-from-resume-ignored` (*outcomes*, second test).

Remaining survivor:

- `object-delta-no-first-chunk`: not observable through the public API. `@lugos/core` declares the `object.delta` event but no lugos agent emits it (a structured output streams as `text.delta`, `packages/core/src/domain/transition.ts`), so a traced lugos agent never shows the difference. Only a hand-written `Agent` that emits `object.delta` would, which is not a task an application performs. The catalogue entry is right about the source; the guarantee has no public witness while core emits no `object.delta`.

## Findings

- **A test pitfall, fixed in the usage tests.** `expect(attributes).not.toHaveProperty('a.b')` reads a dotted key as a path, so it passes even when the attribute `a.b` exists. That is why `estimated-usage-reported` and `run-totals-on-every-span` survived the first run of the rewritten tests. The usage tests now assert `expect(attributes['a.b']).toBeUndefined()`.
- **The same pitfall in a kept conformance test, reported and not changed.** `acceptance/conventions.test.ts`, line 41, asserts the fixture's omitted attributes with `not.toHaveProperty(attribute.name)`, so it cannot fail for a dotted name. Changing a conformance suite is a design decision (G-2): the fix is `toHaveProperty([attribute.name])` or an indexed `toBeUndefined()`.
- **Coverage and usage tests.** Usage tests import the built `dist/`, so they add nothing to the Node coverage of `src/`. Removing the three source-importing tests `outcomes`, `identity` and `wrapper` dropped `packages/otel/src/**` to 80.76 % of branches; keeping `wrapper.test.ts` alone restores it (lines 98.1 %, branches 90.38 % for the package's source-importing tests). Every package whose tests move to `test/usage/` meets the same limit: a source-importing test stays while the thresholds need it (decisions.md, 21:23, 2 Dec).
- **No defect in `src/`.**

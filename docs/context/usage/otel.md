# Usage registry: `@lugos/otel`

M10 deliverable D-1 for `@lugos/otel` (task T3). The fault catalogue is [`scripts/faults/otel.json`](../../../scripts/faults/otel.json) (70 faults); the baseline report, run on the suite before any change, is [`otel.baseline.json`](otel.baseline.json); the report on the final suite is [`otel.writer.json`](otel.writer.json).

## User tasks, exports, guide and usage tests

The entry point `@lugos/otel` exports `tracedAgent`, `TraceOptions` and `GEN_AI_SEMCONV`. All three are used by usage tests; [`exclusions.json`](../../../typescript/packages/otel/test/usage/exclusions.json) lists none.

| User task | Exports used | Guide section ([otel.md](../../guides/otel.md)) | Usage test |
|---|---|---|---|
| Trace an agent's runs with my own tracer, nested under my request span | `tracedAgent`, `TraceOptions`, `GEN_AI_SEMCONV` | A complete program; The steps, 1 to 3 and 5 | [`trace-agent-runs.test.ts`](../../../typescript/packages/otel/test/usage/trace-agent-runs.test.ts) |
| Tell failed runs and tool calls from stop reasons, across an approval pause, a resume and a crash recovery | `tracedAgent` | Failure cases | [`read-run-outcomes-from-spans.test.ts`](../../../typescript/packages/otel/test/usage/read-run-outcomes-from-spans.test.ts) |
| Find the model call that made a run fail: a cut stream or a provider error (added in `lugos-9tm.5`) | `tracedAgent` | Failure cases | [`find-the-failed-model-call-in-spans.test.ts`](../../../typescript/packages/otel/test/usage/find-the-failed-model-call-in-spans.test.ts) |
| Attach my agent id and a pseudonymous user id to traces | `tracedAgent`, `TraceOptions` | The steps, 4 | [`attach-caller-identity.test.ts`](../../../typescript/packages/otel/test/usage/attach-caller-identity.test.ts) |
| Record message content for a backend allowed to hold it (off by default) | `tracedAgent`, `TraceOptions` | The steps, 6 | [`record-message-content.test.ts`](../../../typescript/packages/otel/test/usage/record-message-content.test.ts) |
| Use the traced agent wherever an agent goes: iterate, await the result only, break, cancel, serve over AG-UI | `tracedAgent` | The steps, 3 | [`use-a-traced-agent-like-any-agent.test.ts`](../../../typescript/packages/otel/test/usage/use-a-traced-agent-like-any-agent.test.ts) |
| See which prompt version answered, and the cached and reasoning tokens of each model call (added in M12 T9) | `tracedAgent`, `TraceOptions` | The steps, 7 | [`record-prompt-and-token-details.test.ts`](../../../typescript/packages/otel/test/usage/record-prompt-and-token-details.test.ts) |
| Record message content with my own redaction, so that no secret reaches the backend (added in M13 T7) | `tracedAgent`, `Redact`, `RedactWhere` | The steps, 6; Redact recorded content | [`redact-recorded-content.test.ts`](../../../typescript/packages/otel/test/usage/redact-recorded-content.test.ts) |
| Put the run's trace context on my own model, A2A and MCP requests (added in M14 T9) | `traceCarrier`, `TraceCarrier`, `tracedAgent`, `TraceOptions` | Propagate trace context | [`propagate-trace-context.test.ts`](../../../typescript/packages/otel/test/usage/propagate-trace-context.test.ts) |
| Record the GenAI metrics through my own `Meter` (added in M14 T8) | `tracedAgent`, `TraceOptions` (`meter`) | Record the GenAI metrics | none in `usage/`: `meter` is an option, not an export; [`acceptance/metrics.test.ts`](../../../typescript/packages/otel/test/acceptance/metrics.test.ts) holds FR-GOV21 to FR-GOV23 |

## Pre-existing tests and their decisions

Faults are the baseline's `caught` entries for the test; "now caught by" names the final suite's tests (usage files abbreviated: *trace*, *outcomes*, *identity*, *content*, *like-any*).

| Test (file, criterion) | Decision | Reason | Faults it caught in the baseline | Now caught by |
|---|---|---|---|---|
| `acceptance/conventions.test.ts`, FR-OT1 | kept | Standards conformance suite against the vendored `semantic-conventions-genai` v0.1.0 fixture (G-2); since T4 it catches no fault alone (`hrtime-nanoseconds-wrong` is also caught by *trace*, `conversation-from-options-ignored` by *outcomes*). T4 replaced its dotted `not.toHaveProperty(attribute.name)` (line 41), vacuous under Bun's runner, by an indexed `toBeUndefined()` | 31, among them `semconv-version-wrong`, `chat-span-kind-internal`, `parent-ignored`, `start-time-rereads-clock`, `hrtime-nanoseconds-wrong`, `conversation-from-options-ignored` | itself, and each also by a usage test |
| `acceptance/disabled.test.ts`, FR-OT3 | kept (internal) | Guards an invariant no public seam shows: importing the package and building a traced agent add no `globalThis` key, start no timer and call no `fetch`, observed in a fresh module scope through a dynamic import of `src/`. The module scope is fresh under Vitest only: Bun's runner shares the module cache and `globalThis` between files, so the no-side-effect half holds on `test-node` | `traced-agent-renamed` | itself, *trace* (third test: the inner agent run untraced) |
| `unit/fold.test.ts`, FR-OT6 | kept (internal) | The pure fold: every started span ends exactly once over every terminal outcome (including `budget` and a replayed `run.started` without a model), no content in ops unless `content: 'span'`, and purity, which no public seam shows | `input-recorded-by-default`, `run-input-tokens-last-step-only`, `run-output-tokens-add-input`, `recovered-usage-not-counted`, `tool-arguments-recorded-by-default`, `tool-error-type-holds-message`, `tool-result-recorded-by-default`, `resumed-call-no-span`, `run-end-leaves-children-open` | itself, and each also by *outcomes*, *content* or *trace* |
| `acceptance/content.test.ts`, FR-OT4 | merged into *content* | Same task as *content* ("record message content"); its default-off canary half is now the first half of *content*'s FR-OT4 test | `agent-span-name-drops-agent`, `input-recorded-by-default`, `input-messages-missing-in-span-mode`, `tool-arguments-recorded-by-default`, `tool-arguments-left-as-text`, `tool-span-named-after-call-id`, `tool-error-type-holds-message`, `tool-result-recorded-by-default`, `output-messages-missing-in-span-mode`, `content-default-span`, `end-attributes-dropped` | *content* (FR-OT4) for every one; also *fold* and others |
| `acceptance/identity.test.ts`, FR-OT7 | rewritten as *identity* | A user task, written as a program over `@lugos/*` | `agent-span-name-drops-agent`, `agent-name-missing-everywhere`, `chat-span-misses-shared-attributes`, `agent-id-dropped`, `run-attributes-overwrite-lugos`, `run-attributes-dropped`, `tool-span-misses-shared-attributes`, `run-attributes-without-run-options` | *identity* (FR-OT7) for every one |
| `acceptance/identity.test.ts`, FR-PD4 (span half) | moved to *content* | Provider data is content that is never recorded: the same page as the other never-recorded content | none (no catalogue fault targets it) | *content* (FR-PD4) carries the ID |
| `acceptance/outcomes.test.ts`, FR-OT2 | rewritten as *outcomes* | A user task, one test per scenario since T4 (tool error and denial, max_steps, run.error, approval and resume, recovery, conversation id); adds an `afterTool` hook that throws with a tool span open, and the conversation id of a started and of a resumed run | 24, e.g. `tool-error-status-unset`, `denied-tool-status-error`, `denied-tool-not-marked`, `resumed-flag-missing`, `interrupt-marks-chat-not-tool`, `stop-reason-other-than-end-is-error`, `run-error-type-is-name`, `run-error-status-unset`, `error-status-on-successful-spans`, `recovered-usage-not-counted` | *outcomes* (FR-OT2) for 22; `run-output-tokens-add-input` by *trace* (and *conventions*, *fold*), `usage-events-not-re-yielded` by *like-any* (and *conventions*) |
| `acceptance/wrapper.test.ts`, FR-OT5 | deleted (T4), merged into *like-any* | Kept in T3 only as a Node coverage carrier; since main `44883bc` usage tests count toward the coverage of `src/` (usage tests alone: 99.36 % lines, 95.19 % branches of `packages/otel/src`). Its title was *like-any*'s word for word; *like-any* now carries FR-OT5 and its `shape` also compares each span's `kind` and whether it is a child of the agent span | `agent-span-name-drops-agent`, `chat-span-named-after-provider`, `tool-span-named-after-call-id`, `stop-reason-missing`, `end-time-ignores-clock`, `end-attributes-dropped`, `break-does-not-abort`, `break-does-not-drain`, `result-only-not-traced`, `usage-events-not-re-yielded` | *like-any* for every one |
| `unit/entry-point.test.ts` (no ID) | deleted | Asserted that the two values are exported; every usage test imports them from `@lugos/otel`, and `check-usage` checks the exports | none | (usage tests, `check-usage`) |
| `support/client.ts` | deleted (T4) | Helper of `wrapper.test.ts` only; *like-any* inlines the AG-UI client | — | — |
| `support/tracing.ts` | trimmed | `memorySavePort` and its imports served only `outcomes.test.ts` | — | — |

Criterion IDs: FR-OT1, FR-OT3 and FR-OT6 stay in their files; FR-OT2, FR-OT4, FR-OT5, FR-OT7 and FR-PD4 are carried by the usage tests above. `check-criteria` exits 0.

## Test counts

| | Files | Tests |
|---|---|---|
| Before | 8 (6 acceptance, 2 unit) | 9 |
| After T3 | 9 (3 acceptance, 1 unit, 5 usage) | 14 |
| After T4 | 8 (2 acceptance, 1 unit, 5 usage) | 17 (3 internal or conformance, 14 usage) |

## Fault reports

Baseline: 60 caught, 10 survived. Final: 69 caught, 1 survived. Every fault caught in the baseline is caught in the final suite (FR-USE4).

The challenger's 11 faults (`otel.challenge.md`), replayed on the final suite: 11 caught (4 had survived the T3 suite). Each is caught by a usage test; `ch-chat-end-time-at-start` and `ch-hrtime-seconds-rounded` also by the conformance suite.

Newly caught survivors, each by a usage test: `model-id-split-on-last-colon` (*trace*: a model id `local:small-model:3b`), `estimated-usage-reported` (*trace*: a model that reports no usage), `json-output-not-serialised` (*content*: a structured output), `run-end-parent-before-children` and `run-totals-on-every-span` (*outcomes*: end order, and an interrupted tool span without `lugos.stop_reason`), `caller-signal-replaces-own`, `caller-signal-ignored` and `events-consumed-twice-allowed` (*like-any*), `conversation-from-resume-ignored` (*outcomes*, second test).

Remaining survivor:

- `object-delta-no-first-chunk` (corrected under Judge findings: a hand-written `Agent` observes it, and it is now caught): recorded at T4 as not observable through the public API. `@lugos/core` declares the `object.delta` event but no lugos agent emits it (a structured output streams as `text.delta`, `packages/core/src/domain/transition.ts`), so a traced lugos agent never shows the difference. Only a hand-written `Agent` that emits `object.delta` would, which is not a task an application performs. The catalogue entry is right about the source; the guarantee has no public witness while core emits no `object.delta`.

## Findings

- **A test pitfall under Bun, fixed in the usage tests.** On Bun's runner, `expect(attributes).not.toHaveProperty('a.b')` reads a dotted key as a path, so it passes even when the attribute `a.b` exists (Vitest checks the own key first, so `test-node` was not affected). The fault runner runs Bun, which is why `estimated-usage-reported` and `run-totals-on-every-span` survived the first run of the rewritten tests. The tests now assert `expect(attributes['a.b']).toBeUndefined()`.
- **The same pitfall in the conformance suite, fixed in T4.** `acceptance/conventions.test.ts`, line 41, asserted the fixture's 17 omitted or on-error attributes with `not.toHaveProperty(attribute.name)`, vacuous under Bun's runner; it now uses an indexed `toBeUndefined()`, which strengthens the suite (G-2).
- **Coverage and usage tests.** In T3 usage tests imported `dist/` without counting toward Node coverage, so `wrapper.test.ts` stayed to hold the 85 % branch threshold. Main `44883bc` resolves `@lugos/*` to `src/` under Vitest; the usage tests alone now cover 99.36 % of lines and 95.19 % of branches of `packages/otel/src`, and `wrapper.test.ts` is gone.
- **No defect in `src/`.**

## T5 minimality

The minimality report (`docs/context/usage/minimality.md`, FR-USE5) flagged one otel test, which caught no catalogue fault alone, covered no export alone and had no recorded reason:

| Test | Decision | Reason |
|---|---|---|
| `read-run-outcomes-from-spans.test.ts`, "given a durable run that crashed after its model call, when a traced run recovers it …" | merged into the same file's approval-and-resume test | Neither the README nor the guide states the recovery guarantee, so it has no fault of its own to add. Its faults (`recovered-usage-not-counted` and the challenger's `ch-run-totals-exclude-estimates`) are also caught by `unit/fold.test.ts` and *trace*. Its scenario and every one of its assertions now close the approval test, whose title names the recovery: the file's task is "across an approval pause, a resume and a crash recovery". |

Counts: 17 tests before, 16 after (3 internal or conformance, 13 usage).

`otel.final.json` holds 81 faults (the catalogue plus the challenger's), 80 caught and 1 survived (`object-delta-no-first-chunk`). That is the same as main's report: no fault is lost. `bun scripts/minimality.ts docs/context/usage/otel.final.json --out <file>` lists 16 otel tests and no `**none**` row.

## Judge findings

M10 judgment (`lugos-aj9.7`): F3, F4 and F8 fixed in the usage tests; `src/` unchanged. **F4:** `use-a-traced-agent-like-any-agent` traces a hand-written `Agent` whose step streams `object.delta` events (`tracedAgent` accepts any agent, and `object.delta` is in the public `AgentEvent` union) and asserts `gen_ai.response.time_to_first_chunk` on its chat span (README, Spans, `chat`); `object-delta-no-first-chunk` is caught, so the Fault reports section's "not observable through the public API" was wrong. **F3 (`traced.ts:48`):** `attach-caller-identity` FR-OT7 now also traces a run started without options and asserts that `runAttributes` is called with `{}` and its attribute lands on the agent span (README, Options: "called once per run with the run's options"). Fault added: `min-run-attributes-without-options`, caught by FR-OT7 alone. **F8:** two titles over 400 characters are now at most 300, their criterion IDs kept. Report: [otel.final.json](otel.final.json), 82 of 82 caught, no survivor, none lost.

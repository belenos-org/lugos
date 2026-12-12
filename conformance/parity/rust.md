# Parity map: Rust implementation

One row per reference test file of the waves at the spec pin, and one per package outside them ([ADR 0018](../../docs/decisions/0018-multi-language-ports.md), section 4): waves 1 and 2 are M15's, wave 3 (`context`, `models`, `governance`) is M18's ([ADR 0021](../../docs/decisions/0021-models-context-governance-ports.md), section 2), wave 4 (`mcp`, `a2a`) is M22's ([ADR 0027](../../docs/decisions/0027-rust-protocol-ports.md), section 7), and wave 5 (`ag-ui`, `elysia`) is M23's ([ADR 0029](../../docs/decisions/0029-web-framework-plugins.md), section 6). `check-parity` counts the entries the Rust implementation tests carry, from each test module's `Ports:` line and each test's title; every entry not ported has one gap, its title as a JSON string, then its reason: `ts-only: <why>`, `divergence D-n` or `pending T-n`.

Divergences that no entry shows: D-62, the cases `tool-gone-approved`, `tool-gone-begun` and `tool-gone-settled` of `conformance/fixtures/retries/`, and D-63, the cases `rerun-refuses`, `rerun-throws`, `retry-throws`, `tool-now-read` and `tool-now-end`, which are recorded from the reference and which Rust does not resume like it yet ([divergences](../divergences.md)).

| Reference file | Ported | Gaps |
|---|---|---|
| `packages/context/test/acceptance/compaction.test.ts` | 3 / 3 | — |
| `packages/context/test/acceptance/media-compaction.test.ts` | 1 / 1 | — |
| `packages/context/test/acceptance/redaction-first-call.test.ts` | 1 / 1 | — |
| `packages/context/test/acceptance/redaction.test.ts` | 2 / 2 | — |
| `packages/context/test/acceptance/tool-selection.test.ts` | 1 / 1 | — |
| `packages/context/test/unit/media-redaction.test.ts` | 1 / 1 | — |
| `packages/context/test/usage/compact-a-run-that-holds-images.test.ts` | 1 / 1 | — |
| `packages/context/test/usage/keep-a-long-run-inside-the-context-window.test.ts` | 2 / 2 | — |
| `packages/context/test/usage/offer-only-the-tools-a-step-needs.test.ts` | 1 / 1 | — |
| `packages/context/test/usage/redact-what-a-model-call-sends.test.ts` | 2 / 2 | — |
| `packages/core/test/acceptance/abort-hooks.test.ts` | 2 / 2 | — |
| `packages/core/test/acceptance/answer-channel.test.ts` | 7 / 7 | — |
| `packages/core/test/acceptance/answers-and-tool-errors.test.ts` | 4 / 4 | — |
| `packages/core/test/acceptance/budgets.test.ts` | 8 / 8 | — |
| `packages/core/test/acceptance/cancellation.test.ts` | 4 / 4 | — |
| `packages/core/test/acceptance/configuration.test.ts` | 2 / 2 | — |
| `packages/core/test/acceptance/conversation.test.ts` | 5 / 5 | — |
| `packages/core/test/acceptance/durable-runs.test.ts` | 5 / 5 | — |
| `packages/core/test/acceptance/elicitation.test.ts` | 2 / 2 | — |
| `packages/core/test/acceptance/held-text.test.ts` | 2 / 2 | — |
| `packages/core/test/acceptance/history-budget.test.ts` | 1 / 1 | — |
| `packages/core/test/acceptance/incomplete-replies.test.ts` | 3 / 3 | — |
| `packages/core/test/acceptance/interrupt-resume.test.ts` | 4 / 4 | — |
| `packages/core/test/acceptance/long-run.test.ts` | 1 / 1 | — |
| `packages/core/test/acceptance/middleware.test.ts` | 4 / 4 | — |
| `packages/core/test/acceptance/per-run-model.test.ts` | 1 / 1 | — |
| `packages/core/test/acceptance/prepare-model.test.ts` | 7 / 7 | — |
| `packages/core/test/acceptance/provider-data.test.ts` | 4 / 4 | — |
| `packages/core/test/acceptance/recovery.test.ts` | 9 / 9 | — |
| `packages/core/test/acceptance/returned-ask.test.ts` | 4 / 5 | "ends the call tool_failed without an interrupt when its carry or its form is not JSON (Regression: M6 judge finding, c973b5c)": divergence D-10 |
| `packages/core/test/acceptance/run-handle.test.ts` | 1 / 1 | — |
| `packages/core/test/acceptance/structured-output.test.ts` | 1 / 1 | — |
| `packages/core/test/acceptance/text-run.test.ts` | 2 / 2 | — |
| `packages/core/test/acceptance/tool-loop.test.ts` | 5 / 5 | — |
| `packages/core/test/acceptance/tool-not-offered.test.ts` | 1 / 1 | — |
| `packages/core/test/acceptance/tool-usage.test.ts` | 3 / 3 | — |
| `packages/core/test/acceptance/usage-details.test.ts` | 2 / 2 | — |
| `packages/core/test/unit/failed-save-usage.test.ts` | 1 / 1 | — |
| `packages/core/test/unit/interrupt-order.test.ts` | 3 / 3 | — |
| `packages/core/test/unit/media-input.test.ts` | 5 / 5 | — |
| `packages/core/test/unit/prepare-model.test.ts` | 2 / 2 | — |
| `packages/core/test/unit/transition.test.ts` | 1 / 1 | — |
| `packages/core/test/unit/unsaved-usage.test.ts` | 2 / 2 | — |
| `packages/core/test/usage/answer-with-a-tool.test.ts` | 5 / 5 | — |
| `packages/core/test/usage/approve-a-tool-call-and-resume.test.ts` | 8 / 8 | — |
| `packages/core/test/usage/ask-the-user-a-question.test.ts` | 3 / 3 | — |
| `packages/core/test/usage/cancel-a-run.test.ts` | 5 / 6 | "given a run handle, when it is iterated twice, or iterated after result drained it, then the second consumer gets LugosError run_consumed: a run has one consumer": ts-only: result() takes the RunHandle by value, so a second consumer does not compile |
| `packages/core/test/usage/continue-a-conversation.test.ts` | 1 / 1 | — |
| `packages/core/test/usage/end-a-run-with-an-answer-tool.test.ts` | 5 / 5 | — |
| `packages/core/test/usage/guard-steps-with-middleware.test.ts` | 7 / 7 | — |
| `packages/core/test/usage/handle-a-run-that-stops-early.test.ts` | 9 / 9 | — |
| `packages/core/test/usage/keep-provider-data-between-model-calls.test.ts` | 1 / 2 | "given provider data that is not JSON (a buggy adapter), when it arrives, then the model call is charged, the run ends with run.error provider_data_invalid and no later part is read into the reply": ts-only: Rust provider data is a serde_json value, which holds only JSON |
| `packages/core/test/usage/limit-the-tokens-of-a-run.test.ts` | 6 / 6 | — |
| `packages/core/test/usage/make-a-run-durable.test.ts` | 6 / 6 | — |
| `packages/core/test/usage/read-the-cache-and-reasoning-tokens-of-a-run.test.ts` | 1 / 1 | — |
| `packages/core/test/usage/return-an-image-from-a-tool.test.ts` | 2 / 2 | — |
| `packages/core/test/usage/return-structured-output.test.ts` | 3 / 4 | "given an output whose JSON Schema is not an object, or a JSON Schema without a validator, when the agent is defined, then it is refused": ts-only: an OutputSchema's schema is a JSON object map and its check is required, so neither case compiles |
| `packages/core/test/usage/rewrite-a-model-request-before-it-is-sent.test.ts` | 2 / 2 | — |
| `packages/core/test/usage/run-with-the-users-own-model.test.ts` | 1 / 1 | — |
| `packages/core/test/usage/search-documents-through-a-vector-port.test.ts` | 2 / 2 | — |
| `packages/core/test/usage/send-an-image-or-a-pdf-to-a-model.test.ts` | 2 / 2 | — |
| `packages/core/test/usage/stream-a-run-to-a-client.test.ts` | 4 / 4 | — |
| `packages/core/test/usage/transcribe-a-voice-message.test.ts` | 1 / 1 | — |
| `packages/evals/test/acceptance/cases-from-runs.test.ts` | 5 / 5 | — |
| `packages/evals/test/acceptance/comparison.test.ts` | 1 / 1 | — |
| `packages/evals/test/acceptance/default-report.test.ts` | 1 / 1 | — |
| `packages/evals/test/acceptance/feedback.test.ts` | 1 / 1 | — |
| `packages/evals/test/acceptance/heuristics.test.ts` | 1 / 1 | — |
| `packages/evals/test/acceptance/judges.test.ts` | 5 / 5 | — |
| `packages/evals/test/acceptance/media-judge.test.ts` | 1 / 1 | — |
| `packages/evals/test/acceptance/online.test.ts` | 5 / 5 | — |
| `packages/evals/test/acceptance/run-handle-contract.test.ts` | 0 / 9 | "it(name, run)": divergence D-5<br>"reading only result runs the run and gives the inner run's result": divergence D-5<br>"iterating yields the inner run's events unchanged, then result gives its result": divergence D-5<br>"a second iteration, or one after result was read, throws LugosError run_consumed": divergence D-5<br>"result read while iterating resolves once the iteration ends, every event to the iterator": divergence D-5<br>"breaking out before result is read aborts the model call, and the run ends aborted": divergence D-5<br>"breaking out after result was read leaves the run to end, and result gives its end": divergence D-5<br>"the caller's signal reaches the model call: aborting it ends the run aborted": divergence D-5<br>"run options reach the inner run: a per-run model replaces the agent model": divergence D-5 |
| `packages/evals/test/acceptance/trajectory.test.ts` | 2 / 2 | — |
| `packages/evals/test/acceptance/trials.test.ts` | 4 / 4 | — |
| `packages/evals/test/unit/media-cases.test.ts` | 1 / 1 | — |
| `packages/evals/test/usage/check-that-citations-were-retrieved.test.ts` | 4 / 4 | — |
| `packages/evals/test/usage/compare-a-new-version-with-the-last-report.test.ts` | 1 / 1 | — |
| `packages/evals/test/usage/compare-two-versions-with-a-pairwise-judge.test.ts` | 2 / 2 | — |
| `packages/evals/test/usage/forbid-sources.test.ts` | 4 / 4 | — |
| `packages/evals/test/usage/gate-ci-on-thresholds.test.ts` | 2 / 2 | — |
| `packages/evals/test/usage/grade-answers-with-a-judge-model.test.ts` | 3 / 3 | — |
| `packages/evals/test/usage/keep-scores-as-feedback-records.test.ts` | 1 / 1 | — |
| `packages/evals/test/usage/measure-a-flaky-agent-over-several-trials.test.ts` | 1 / 1 | — |
| `packages/evals/test/usage/read-a-golden-set-from-jsonl.test.ts` | 2 / 2 | — |
| `packages/evals/test/usage/render-a-report-as-markdown.test.ts` | 2 / 2 | — |
| `packages/evals/test/usage/run-a-golden-set-and-read-its-report.test.ts` | 5 / 5 | — |
| `packages/evals/test/usage/score-abstention.test.ts` | 2 / 2 | — |
| `packages/evals/test/usage/score-answers-against-the-expected-output.test.ts` | 2 / 2 | — |
| `packages/evals/test/usage/score-production-runs-in-the-background.test.ts` | 1 / 1 | — |
| `packages/evals/test/usage/score-the-tool-calls-of-a-run.test.ts` | 2 / 2 | — |
| `packages/evals/test/usage/turn-a-production-run-into-a-regression-case.test.ts` | 2 / 2 | — |
| `packages/evals/test/usage/validate-structured-output.test.ts` | 2 / 2 | — |
| `packages/evals/test/usage/write-a-scorer-of-your-own.test.ts` | 3 / 3 | — |
| `packages/governance/test/acceptance/audit.test.ts` | 4 / 4 | — |
| `packages/governance/test/acceptance/encrypted.test.ts` | 4 / 4 | — |
| `packages/governance/test/acceptance/key-rotation.test.ts` | 1 / 1 | — |
| `packages/governance/test/acceptance/media-encrypted.test.ts` | 1 / 1 | — |
| `packages/governance/test/acceptance/run-handle-contract.test.ts` | 0 / 9 | "it(name, run)": divergence D-5<br>"reading only result runs the run and gives the inner run's result": divergence D-5<br>"iterating yields the inner run's events unchanged, then result gives its result": divergence D-5<br>"a second iteration, or one after result was read, throws LugosError run_consumed": divergence D-5<br>"result read while iterating resolves once the iteration ends, every event to the iterator": divergence D-5<br>"breaking out before result is read aborts the model call, and the run ends aborted": divergence D-5<br>"breaking out after result was read leaves the run to end, and result gives its end": divergence D-5<br>"the caller's signal reaches the model call: aborting it ends the run aborted": divergence D-5<br>"run options reach the inner run: a per-run model replaces the agent model": divergence D-5 |
| `packages/governance/test/acceptance/sealed-not-json.test.ts` | 1 / 1 | — |
| `packages/governance/test/acceptance/stores.test.ts` | 6 / 6 | — |
| `packages/governance/test/acceptance/wrappers.test.ts` | 7 / 7 | — |
| `packages/governance/test/usage/audit-who-decided-what.test.ts` | 1 / 1 | — |
| `packages/governance/test/usage/keep-tenants-apart-and-forget-a-subject.test.ts` | 1 / 1 | — |
| `packages/governance/test/usage/keep-your-keys-in-a-key-ring.test.ts` | 1 / 1 | — |
| `packages/governance/test/usage/seal-stored-content-with-your-keys.test.ts` | 1 / 1 | — |
| `packages/governance/test/usage/type-a-store-adapter-as-a-managed-store.test.ts` | 2 / 2 | — |
| `packages/governance/test/usage/write-audit-entries-as-json-lines.test.ts` | 1 / 1 | — |
| `packages/hitl/test/acceptance/approval-effect.test.ts` | 1 / 1 | — |
| `packages/hitl/test/acceptance/approvals.test.ts` | 2 / 2 | — |
| `packages/hitl/test/acceptance/ask.test.ts` | 1 / 1 | — |
| `packages/hitl/test/acceptance/durable-config.test.ts` | 1 / 1 | — |
| `packages/hitl/test/acceptance/durable-runs.test.ts` | 7 / 7 | — |
| `packages/hitl/test/acceptance/kill-points.test.ts` | 4 / 4 | — |
| `packages/hitl/test/acceptance/managed-stores.test.ts` | 7 / 8 | "given managed memory stores whose clock gives negative times or times that String writes in exponent form, when every unit is listed one per page, then each page accepts the cursor the store issued and every unit is listed once": divergence D-10 |
| `packages/hitl/test/acceptance/task-status.test.ts` | 3 / 3 | — |
| `packages/hitl/test/usage/answer-an-approval-request.test.ts` | 4 / 4 | — |
| `packages/hitl/test/usage/approve-a-tool-call-later.test.ts` | 5 / 5 | — |
| `packages/hitl/test/usage/ask-the-user-a-question.test.ts` | 5 / 5 | — |
| `packages/hitl/test/usage/check-a-form-and-its-answer.test.ts` | 5 / 5 | — |
| `packages/hitl/test/usage/keep-runs-and-approvals-per-tenant.test.ts` | 27 / 27 | — |
| `packages/hitl/test/usage/let-unanswered-requests-expire.test.ts` | 2 / 2 | — |
| `packages/hitl/test/usage/list-a-reviewers-queue.test.ts` | 2 / 2 | — |
| `packages/hitl/test/usage/record-approval-requests.test.ts` | 3 / 3 | — |
| `packages/hitl/test/usage/recover-a-run-after-a-crash.test.ts` | 5 / 5 | — |
| `packages/hitl/test/usage/report-a-run-as-a-task.test.ts` | 3 / 3 | — |
| `packages/hitl/test/usage/survive-a-process-restart.test.ts` | 1 / 1 | — |
| `packages/models/test/acceptance/cached-model-keys.test.ts` | 2 / 2 | — |
| `packages/models/test/acceptance/cached-model.test.ts` | 13 / 15 | "FR-RES18: given a cache hit with a signal aborted before the model call, when it streams, then it rejects with signal.reason and yields no part": divergence D-3<br>"FR-RES18: given a cache whose set rejects and an onError that throws, when a request streams, then every part is delivered and no rejection is left unhandled": divergence D-34 |
| `packages/models/test/acceptance/cached-prompt-source.test.ts` | 18 / 23 | "FR-RES26: given a cached label whose revalidation rejects and an onError that throws, when it is fetched stale, then the stale entry is returned and no rejection is left unhandled": divergence D-35<br>"FR-RES26: given a fallback and a failing source, when a miss is fetched with an aborted signal, before or during the source call, then it rejects with signal.reason and the fallback is not called": divergence D-3<br>"FR-RES26: given a warm cache, when a prompt is fetched with an aborted signal, then it rejects with signal.reason": divergence D-3<br>"FR-RES26: given the contract, then it has its seven cases": divergence D-3<br>"abort: a fetch with an aborted signal rejects with signal.reason, unwrapped": divergence D-3 |
| `packages/models/test/acceptance/fallback-model.test.ts` | 16 / 20 | "FR-RES13: given row 7, the signal is aborted while a waits, when fallbackModel streams with the default predicate, then it rejects with signal.reason, unwrapped, and never calls b": divergence D-3<br>"FR-RES13: given row 8, a throws signal.reason after an abort and the reason has retryable: true, when fallbackModel streams with the default predicate, then it rejects with signal.reason and never calls b": divergence D-3<br>"FR-RES13: given row 14, a yields a retryable error part first and the signal is aborted inside onFallBack, when fallbackModel streams with the default predicate, then it rejects with signal.reason, unwrapped, and never calls b": divergence D-3<br>"FR-RES13: given a signal aborted before the model call and a that ignores it and yields a retryable error part first, when fallbackModel streams with the default predicate, then it rejects with signal.reason, unwrapped, and never calls b": divergence D-3 |
| `packages/models/test/acceptance/model-port-contract.test.ts` | 1 / 1 | — |
| `packages/models/test/acceptance/prompt-cache-keys.test.ts` | 3 / 3 | — |
| `packages/models/test/acceptance/rate-limited.test.ts` | 4 / 5 | "FR-RES19: given a release that throws and an inner port still waiting, when the signal aborts, then release is called once, the abort raises nothing and no exception is left uncaught": divergence D-36 |
| `packages/models/test/acceptance/routed-model.test.ts` | 2 / 2 | — |
| `packages/models/test/usage/fall-back-to-another-model.test.ts` | 3 / 3 | — |
| `packages/models/test/usage/read-a-prompt-through-a-cache.test.ts` | 2 / 2 | — |
| `packages/models/test/usage/replay-a-cached-reply.test.ts` | 2 / 2 | — |
| `packages/models/test/usage/route-each-model-call-to-a-model-you-choose.test.ts` | 2 / 2 | — |
| `packages/models/test/usage/wait-for-your-rate-limiter.test.ts` | 2 / 2 | — |
| `packages/otel/test/acceptance/adapter-exceptions.test.ts` | 0 / 5 | "given a tracer whose spans throw on every call, when a traced run with a tool call ends, then its result resolves and every span the tracer started is ended": divergence D-59<br>"given a tracer whose startSpan throws for tool spans, when a traced run with a tool call ends, then its result resolves and every other span is ended": divergence D-59<br>"given a meter whose instruments throw, when a traced run ends, then its result resolves and every span is ended": divergence D-59<br>"given content 'span' and a redact that throws on tool results, when a traced run ends, then its result resolves, every span is ended, the tool result is left out and the other content is redacted": divergence D-59<br>"given content 'span' and a redact that always throws, when a traced run ends, then its result resolves, every span is ended and no content attribute is recorded": divergence D-59 |
| `packages/otel/test/acceptance/carrier.test.ts` | 2 / 2 | — |
| `packages/otel/test/acceptance/conventions.test.ts` | 1 / 1 | — |
| `packages/otel/test/acceptance/disabled.test.ts` | 1 / 1 | — |
| `packages/otel/test/acceptance/evaluation-event.test.ts` | 1 / 1 | — |
| `packages/otel/test/acceptance/evaluation-redact.test.ts` | 2 / 2 | — |
| `packages/otel/test/acceptance/media.test.ts` | 1 / 1 | — |
| `packages/otel/test/acceptance/metrics.test.ts` | 3 / 3 | — |
| `packages/otel/test/acceptance/prompt-and-usage.test.ts` | 2 / 2 | — |
| `packages/otel/test/acceptance/redact.test.ts` | 1 / 1 | — |
| `packages/otel/test/acceptance/run-handle-contract.test.ts` | 0 / 9 | "it(name, run)": divergence D-5<br>"reading only result runs the run and gives the inner run's result": divergence D-5<br>"iterating yields the inner run's events unchanged, then result gives its result": divergence D-5<br>"a second iteration, or one after result was read, throws LugosError run_consumed": divergence D-5<br>"result read while iterating resolves once the iteration ends, every event to the iterator": divergence D-5<br>"breaking out before result is read aborts the model call, and the run ends aborted": divergence D-5<br>"breaking out after result was read leaves the run to end, and result gives its end": divergence D-5<br>"the caller's signal reaches the model call: aborting it ends the run aborted": divergence D-5<br>"run options reach the inner run: a per-run model replaces the agent model": divergence D-5 |
| `packages/otel/test/acceptance/tool-name-cardinality.test.ts` | 2 / 2 | — |
| `packages/otel/test/acceptance/tool-usage.test.ts` | 1 / 1 | — |
| `packages/otel/test/unit/clock-steps-back.test.ts` | 1 / 1 | — |
| `packages/otel/test/unit/fold.test.ts` | 1 / 1 | — |
| `packages/otel/test/usage/attach-caller-identity.test.ts` | 1 / 1 | — |
| `packages/otel/test/usage/find-the-failed-model-call-in-spans.test.ts` | 1 / 1 | — |
| `packages/otel/test/usage/propagate-trace-context.test.ts` | 1 / 1 | — |
| `packages/otel/test/usage/read-run-outcomes-from-spans.test.ts` | 5 / 5 | — |
| `packages/otel/test/usage/record-evaluation-results.test.ts` | 2 / 2 | — |
| `packages/otel/test/usage/record-message-content.test.ts` | 2 / 2 | — |
| `packages/otel/test/usage/record-prompt-and-token-details.test.ts` | 1 / 1 | — |
| `packages/otel/test/usage/redact-recorded-content.test.ts` | 1 / 1 | — |
| `packages/otel/test/usage/trace-agent-runs.test.ts` | 3 / 3 | — |
| `packages/otel/test/usage/use-a-traced-agent-like-any-agent.test.ts` | 3 / 3 | — |
| `packages/provider-http/test/acceptance/auth.test.ts` | 5 / 5 | — |
| `packages/provider-http/test/acceptance/cache-hints.test.ts` | 1 / 1 | — |
| `packages/provider-http/test/acceptance/chat.test.ts` | 8 / 8 | — |
| `packages/provider-http/test/acceptance/contract.test.ts` | 1 / 1 | — |
| `packages/provider-http/test/acceptance/embedding.test.ts` | 1 / 1 | — |
| `packages/provider-http/test/acceptance/endpoint.test.ts` | 4 / 4 | — |
| `packages/provider-http/test/acceptance/error-codes.test.ts` | 6 / 6 | — |
| `packages/provider-http/test/acceptance/media.test.ts` | 5 / 5 | — |
| `packages/provider-http/test/acceptance/messages.test.ts` | 13 / 13 | — |
| `packages/provider-http/test/acceptance/responses-cache-writes.test.ts` | 1 / 1 | — |
| `packages/provider-http/test/acceptance/responses-schema.test.ts` | 1 / 1 | — |
| `packages/provider-http/test/acceptance/responses.test.ts` | 14 / 15 | "FR-OR13: given reasoningText that is not a boolean, when the model is built, then LugosConfigError is thrown": divergence D-10 |
| `packages/provider-http/test/acceptance/transcription.test.ts` | 1 / 1 | — |
| `packages/provider-http/test/conformance/live-replay.test.ts` | 5 / 5 | — |
| `packages/provider-http/test/conformance/responses-live-replay.test.ts` | 5 / 5 | — |
| `packages/provider-http/test/endpoints/caller-identity.test.ts` | 1 / 1 | — |
| `packages/provider-http/test/endpoints/credentials.test.ts` | 1 / 1 | — |
| `packages/provider-http/test/endpoints/redirects.test.ts` | 1 / 2 | "FR-PMD20: given the provider’s %s model in a browser, whose fetch answers an opaque redirect under redirect: manual, with maxRetries 1, when it is called, then one request is sent and the call fails with a ProviderError provider_error of status 0, not retryable": divergence D-53 |
| `packages/provider-http/test/usage/add-body-fields-to-model-calls.test.ts` | 5 / 5 | — |
| `packages/provider-http/test/usage/bound-a-model-call-in-time.test.ts` | 0 / 5 | "given timeoutMs and an endpoint that never sends its headers, when a model call runs, then each attempt is cut after timeoutMs and retried, and the model call ends with a retryable ProviderError of status 0": divergence D-7<br>"given idleTimeoutMs and a reply that stops after its first chunk, when a model call runs, then the text that came is kept, the body is cancelled, and the model call ends with a retryable ProviderError of status 0": divergence D-7<br>"given both limits and an endpoint that answers in time, when a model call runs, then the reply is read whole and every wait is ended": divergence D-7<br>"given a limit that is not a positive number, when the provider is configured, then it throws a configuration error naming the option": divergence D-7<br>"given a run with a deadline signal, when the endpoint never answers and no limit is set, then the run ends with stop reason aborted at the deadline": divergence D-3 |
| `packages/provider-http/test/usage/branch-on-why-a-model-call-failed.test.ts` | 2 / 2 | — |
| `packages/provider-http/test/usage/cancel-a-model-call.test.ts` | 1 / 1 | — |
| `packages/provider-http/test/usage/configure-the-provider.test.ts` | 3 / 3 | — |
| `packages/provider-http/test/usage/connect-a-messages-endpoint.test.ts` | 7 / 7 | — |
| `packages/provider-http/test/usage/connect-an-agent-to-a-chat-endpoint.test.ts` | 1 / 1 | — |
| `packages/provider-http/test/usage/connect-an-open-responses-endpoint.test.ts` | 7 / 7 | — |
| `packages/provider-http/test/usage/embed-texts.test.ts` | 3 / 3 | — |
| `packages/provider-http/test/usage/handle-endpoint-failures-and-retries.test.ts` | 5 / 5 | — |
| `packages/provider-http/test/usage/read-a-streamed-chat-reply.test.ts` | 7 / 7 | — |
| `packages/provider-http/test/usage/run-with-a-key-per-user.test.ts` | 3 / 3 | — |
| `packages/provider-http/test/usage/send-a-conversation-to-a-chat-endpoint.test.ts` | 4 / 4 | — |
| `packages/provider-http/test/usage/send-a-tool-image-through-a-chat-endpoint.test.ts` | 1 / 1 | — |
| `packages/provider-http/test/usage/supply-credentials-at-each-request.test.ts` | 7 / 8 | "given credentials of the wrong type, when the provider or a model is built, then it throws LugosConfigError before any request": ts-only: `api_key` is a `Resolvable<String>` and `headers` a `Supplied<Vec<(String, String)>>`, so the type checker refuses credentials of another type |
| `packages/provider-http/test/usage/transcribe-audio.test.ts` | 4 / 4 | — |
| `packages/provider-http/test/usage/use-a-provider-prompt-cache.test.ts` | 2 / 2 | — |
| `packages/rag/test/usage/check-a-listable-vector-store-with-the-contract.test.ts` | 1 / 1 | — |
| `packages/rag/test/usage/chunk-a-markdown-document.test.ts` | 5 / 5 | — |
| `packages/rag/test/usage/cite-only-retrieved-passages.test.ts` | 6 / 6 | — |
| `packages/rag/test/usage/give-the-model-a-search-tool.test.ts` | 3 / 4 | "given an application that aborts a run while the search tool is embedding the model's query, when the run ends, then the embedding adapter saw the abort on its signal, so it could cancel its request": divergence D-3 |
| `packages/rag/test/usage/index-documents.test.ts` | 5 / 6 | "given a signal that the application aborts, when documents are indexed, then the embedder receives that signal and indexing rejects with its reason": divergence D-3 |
| `packages/rag/test/usage/restrict-retrieval-with-a-mandatory-filter.test.ts` | 3 / 3 | — |
| `packages/rag/test/usage/retrieve-passages.test.ts` | 4 / 5 | "given a signal that the application aborts, when the retriever runs, then the embedder receives that signal and the retrieval rejects with its reason": divergence D-3 |
| `packages/testing/test/contracts/conversation-parts.test.ts` wave 2 | 1 / 1 | — |
| `packages/testing/test/contracts/lifecycle-cases.test.ts` wave 2 | 5 / 6 | "given a managed memory conversation store whose clock gives negative times or times that String writes in exponent form, when every conversation is listed one per page, then each page accepts the cursor the store issued and every conversation is listed once": divergence D-10 |
| `packages/testing/test/contracts/listable-vector-port-cases.test.ts` wave 2 | 4 / 4 | — |
| `packages/testing/test/contracts/model-port-cases.test.ts` wave 1 | 6 / 9 | "passes the abort case for a port that rejects with the reason before any part": divergence D-3<br>"passes the abort case for a port that yields a provider-data part before the reason": divergence D-3<br>"fails the abort case for a port that %s": divergence D-3 |
| `packages/testing/test/contracts/prompt-source-cases.test.ts` wave 2 | 1 / 1 | — |
| `packages/testing/test/contracts/run-handle-cases.test.ts` wave 2 | 0 / 2 | "holds eight distinct cases, and the core agent, unwrapped, passes each": divergence D-5<br>"a wrapper that breaks the rule of \"%s\" fails that case": divergence D-5 |
| `packages/testing/test/contracts/run-store-contract.test.ts` wave 1 | 1 / 1 | — |
| `packages/testing/test/contracts/store-cases.test.ts` wave 2 | 4 / 5 | "fails the create case for a store whose loaded journal holds class instances, which JSON data cannot hold": divergence D-10 |
| `packages/testing/test/usage/check-a-conversation-store-with-the-contract.test.ts` wave 1 | 8 / 8 | — |
| `packages/testing/test/usage/check-a-managed-store-with-the-lifecycle-contracts.test.ts` wave 2 | 13 / 13 | — |
| `packages/testing/test/usage/check-a-model-port-with-the-contract.test.ts` wave 1 | 8 / 10 | "abort: with a signal aborted by abort() before the model call, iteration rejects with that reason, unwrapped, before any text-delta or tool-call part": ts-only: the rejection with an AbortSignal's reason is the JavaScript runtime's; a Rust model call has no signal and is aborted by dropping its stream (divergence D-3)<br>"given an adapter that parses the tool-call input instead of passing the text through, when the contract runs, then only the tool-call case fails, with the rule it broke": ts-only: a Rust tool call's input is a String, so an adapter cannot yield a parsed object: the type checker refuses the bug this test plants |
| `packages/testing/test/usage/check-a-prompt-source-with-the-contract.test.ts` wave 2 | 9 / 10 | "abort: a fetch with an aborted signal rejects with signal.reason, unwrapped": divergence D-3 |
| `packages/testing/test/usage/check-a-run-store-with-the-contract.test.ts` wave 1 | 11 / 12 | "parties: the parties a record was created with survive every write and the next acquire": divergence D-61 |
| `packages/testing/test/usage/check-a-vector-port-with-the-contract.test.ts` wave 2 | 11 / 11 | — |
| `packages/testing/test/usage/check-an-agent-wrapper-with-the-run-handle-contract.test.ts` wave 2 | 0 / 11 | "it(name, run)": divergence D-5<br>"reading only result runs the run and gives the inner run's result": divergence D-5<br>"iterating yields the inner run's events unchanged, then result gives its result": divergence D-5<br>"a second iteration, or one after result was read, throws LugosError run_consumed": divergence D-5<br>"result read while iterating resolves once the iteration ends, every event to the iterator": divergence D-5<br>"breaking out before result is read aborts the model call, and the run ends aborted": divergence D-5<br>"breaking out after result was read leaves the run to end, and result gives its end": divergence D-5<br>"the caller's signal reaches the model call: aborting it ends the run aborted": divergence D-5<br>"run options reach the inner run: a per-run model replaces the agent model": divergence D-5<br>"given a wrapper that hands back the inner handle, when the contract runs, then every case passes and the wrapper counted its runs": divergence D-5<br>"given a wrapper that re-yields the events through a generator of its own, when the contract runs, then the cases it breaks fail with the rule they name": divergence D-5 |
| `packages/testing/test/usage/check-an-approval-store-with-the-contract.test.ts` wave 2 | 18 / 19 | "answer: keeps the approver and the authorization of the answer, through every read": divergence D-61 |
| `packages/testing/test/usage/draw-repeatable-random-values.test.ts` wave 1 | 3 / 3 | — |
| `packages/testing/test/usage/forbid-network-access-in-tests.test.ts` wave 1 | 5 / 6 | "given a runtime without EventSource, when a denial is installed and restored, then EventSource is absent again": ts-only: Rust has no EventSource, nor any other ambient network global for a denial to install or remove; a denial is a transport the caller passes |
| `packages/testing/test/usage/keep-conversations-per-tenant-in-memory.test.ts` wave 2 | 1 / 1 | — |
| `packages/testing/test/usage/keep-credentials-out-of-cassette-urls.test.ts` wave 2 | 2 / 2 | — |
| `packages/testing/test/usage/list-the-documents-of-a-memory-vector-port.test.ts` wave 2 | 3 / 3 | — |
| `packages/testing/test/usage/pin-the-clock-and-ids.test.ts` wave 1 | 2 / 2 | — |
| `packages/testing/test/usage/record-http-exchanges-without-secrets.test.ts` wave 1 | 5 / 5 | — |
| `packages/testing/test/usage/replay-recorded-http-exchanges.test.ts` wave 1 | 8 / 8 | — |
| `packages/testing/test/usage/script-a-model.test.ts` wave 1 | 4 / 5 | "given a model call whose signal is aborted, before it or while it streams, when the stream is iterated, then it rejects with the signal reason itself and yields nothing more": ts-only: the rejection with an AbortSignal's reason is the JavaScript runtime's; a Rust model call has no signal and is aborted by dropping its stream (divergence D-3) |
| `packages/testing/test/usage/search-documents-without-an-embedding-model.test.ts` wave 2 | 5 / 5 | — |
| `packages/tools/test/acceptance/agent-tool.test.ts` | 5 / 5 | — |
| `packages/tools/test/acceptance/retrying.test.ts` | 7 / 8 | "FR-RES22: given maxRetries of -1, 1.5 and NaN, when retrying is called, then it throws LugosConfigError": divergence D-10 |
| `packages/tools/test/acceptance/todo-tool.test.ts` | 1 / 1 | — |
| `packages/tools/test/unit/tool-content.test.ts` | 1 / 1 | — |
| `packages/tools/test/usage/ask-approval-before-a-tool-call.test.ts` | 1 / 1 | — |
| `packages/tools/test/usage/bound-a-tool-call-in-time.test.ts` | 4 / 5 | "given timeoutMs without timeoutSignal, when the work never settles, then the default timer ends the tool call with tool_timeout after timeoutMs milliseconds": ts-only: the default timer is the JavaScript runtime's `AbortSignal.timeout`; Rust has no timer without an async runtime (divergence D-7) |
| `packages/tools/test/usage/bring-your-own-json-schema.test.ts` | 1 / 2 | "FR-TL5: given a Standard Schema validator with no JSON Schema form, when it is passed alone as input, then defineTool throws LugosConfigError and the type checker refuses it too": ts-only: a Rust `ToolInputSchema` always holds its JSON Schema, so a check alone does not compile |
| `packages/tools/test/usage/cap-the-size-of-a-tool-result.test.ts` | 3 / 3 | — |
| `packages/tools/test/usage/declare-a-tool-idempotent.test.ts` | 1 / 1 | — |
| `packages/tools/test/usage/define-a-tool-from-a-schema.test.ts` | 3 / 3 | — |
| `packages/tools/test/usage/delegate-a-task-to-a-subagent.test.ts` | 1 / 1 | — |
| `packages/tools/test/usage/fix-a-refused-tool-definition.test.ts` | 4 / 4 | — |
| `packages/tools/test/usage/plan-a-long-run-with-a-todo-list.test.ts` | 1 / 1 | — |
| `packages/tools/test/usage/report-a-tool-failure-to-the-model.test.ts` | 1 / 1 | — |
| `packages/tools/test/usage/retry-an-idempotent-tool.test.ts` | 1 / 1 | — |
| `packages/tools/test/usage/validate-what-a-tool-returns.test.ts` | 3 / 3 | — |
| `packages/a2a/test/acceptance/connect.test.ts` | 1 / 1 | — |
| `packages/a2a/test/acceptance/durable.test.ts` | 2 / 2 | — |
| `packages/a2a/test/acceptance/execute.test.ts` | 3 / 3 | — |
| `packages/a2a/test/acceptance/import.test.ts` | 1 / 1 | — |
| `packages/a2a/test/acceptance/rounds.test.ts` | 3 / 3 | — |
| `packages/a2a/test/conformance/client-parse.test.ts` | 1 / 1 | — |
| `packages/a2a/test/conformance/fixture.test.ts` | 1 / 1 | — |
| `packages/a2a/test/conformance/versions.test.ts` | 1 / 1 | — |
| `packages/a2a/test/unit/imports.test.ts` | 0 / 2 | "carries NFR-4 of M7: imports only @a2a-js/sdk/client, @a2a-js/sdk and @a2a-js/sdk/errors outside lugos, and no node:* module": divergence D-49<br>"carries NFR-4 of M7: reads every import form, so a node:* import or a server entry would be caught": divergence D-49 |
| `packages/a2a/test/usage/answer-a-remote-agent-question.test.ts` | 2 / 2 | — |
| `packages/a2a/test/usage/approve-before-a-message-is-sent.test.ts` | 1 / 1 | — |
| `packages/a2a/test/usage/connect-to-a-remote-agent.test.ts` | 4 / 4 | — |
| `packages/a2a/test/usage/delegate-a-task-to-a-remote-agent.test.ts` | 2 / 2 | — |
| `packages/a2a/test/usage/handle-a-failed-remote-task.test.ts` | 1 / 1 | — |
| `packages/a2a/test/usage/keep-messages-on-the-agents-origin.test.ts` | 1 / 1 | — |
| `packages/a2a/test/usage/send-credentials-with-each-request.test.ts` | 1 / 1 | — |
| `packages/a2a/test/usage/stop-a-delegated-task.test.ts` | 1 / 1 | — |
| `packages/a2ui` | 0 / 14 | "*": out-of-scope |
| `packages/ag-ui/test/acceptance/answer-channel.test.ts` | 2 / 2 | — |
| `packages/ag-ui/test/acceptance/claim-release.test.ts` | 2 / 2 | — |
| `packages/ag-ui/test/acceptance/content-type.test.ts` | 2 / 2 | — |
| `packages/ag-ui/test/acceptance/durable.test.ts` | 1 / 1 | — |
| `packages/ag-ui/test/acceptance/elicitation.test.ts` | 1 / 1 | — |
| `packages/ag-ui/test/acceptance/handler.test.ts` | 3 / 3 | — |
| `packages/ag-ui/test/acceptance/mapping.test.ts` | 3 / 3 | — |
| `packages/ag-ui/test/unit/entry-point.test.ts` | 1 / 1 | — |
| `packages/ag-ui/test/unit/run-finished-result.test.ts` | 1 / 1 | — |
| `packages/ag-ui/test/usage/ask-the-user-to-fill-a-form.test.ts` | 1 / 1 | — |
| `packages/ag-ui/test/usage/decide-in-start-who-runs-what.test.ts` | 4 / 4 | — |
| `packages/ag-ui/test/usage/keep-a-conversation-across-runs.test.ts` | 2 / 2 | — |
| `packages/ag-ui/test/usage/map-run-events-with-agui-events.test.ts` | 5 / 5 | — |
| `packages/ag-ui/test/usage/record-approval-requests.test.ts` | 2 / 2 | — |
| `packages/ag-ui/test/usage/resume-a-run-from-the-clients-answers.test.ts` | 6 / 6 | — |
| `packages/ag-ui/test/usage/serve-a-durable-run.test.ts` | 3 / 3 | — |
| `packages/ag-ui/test/usage/serve-an-agent-to-an-ag-ui-client.test.ts` | 3 / 3 | — |
| `packages/ag-ui/test/usage/show-tool-results-as-activities.test.ts` | 1 / 1 | — |
| `packages/ag-ui/test/usage/stop-a-run-when-the-client-leaves.test.ts` | 1 / 1 | — |
| `packages/elysia/test/acceptance/ask.test.ts` | 3 / 3 | — |
| `packages/elysia/test/acceptance/carry.test.ts` | 1 / 1 | — |
| `packages/elysia/test/acceptance/conversations.test.ts` | 1 / 1 | — |
| `packages/elysia/test/acceptance/durable.test.ts` | 2 / 2 | — |
| `packages/elysia/test/acceptance/plugin.test.ts` | 5 / 5 | — |
| `packages/elysia/test/acceptance/refusals.test.ts` | 2 / 2 | — |
| `packages/elysia/test/acceptance/release.test.ts` | 1 / 1 | — |
| `packages/elysia/test/acceptance/router.test.ts` | 6 / 6 | — |
| `packages/elysia/test/unit/resume.test.ts` | 2 / 2 | — |
| `packages/elysia/test/usage/approve-edit-or-deny-a-tool-call.test.ts` | 2 / 2 | — |
| `packages/elysia/test/usage/ask-the-user-through-a-form.test.ts` | 1 / 1 | — |
| `packages/elysia/test/usage/decide-who-may-answer.test.ts` | 3 / 3 | — |
| `packages/elysia/test/usage/keep-conversations-on-the-server.test.ts` | 1 / 1 | — |
| `packages/elysia/test/usage/list-the-approval-queue.test.ts` | 2 / 2 | — |
| `packages/elysia/test/usage/recover-a-durable-run.test.ts` | 1 / 1 | — |
| `packages/elysia/test/usage/serve-agents-without-elysia.test.ts` | 1 / 1 | — |
| `packages/elysia/test/usage/serve-an-agent-over-http.test.ts` | 3 / 3 | — |
| `packages/elysia/test/usage/wrap-the-approval-desk.test.ts` | 1 / 1 | — |
| `packages/mcp/test/conformance/fixture.test.ts` | 1 / 1 | — |
| `packages/mcp/test/conformance/http-headers.test.ts` | 1 / 1 | — |
| `packages/mcp/test/conformance/json-schema-ref.test.ts` | 1 / 1 | — |
| `packages/mcp/test/conformance/request-state.test.ts` | 1 / 1 | — |
| `packages/mcp/test/conformance/tools-call.test.ts` | 1 / 1 | — |
| `packages/mcp/test/unit/distinct-ids.test.ts` | 1 / 1 | — |
| `packages/mcp/test/unit/rounds.test.ts` | 2 / 2 | — |
| `packages/mcp/test/unit/tools.test.ts` | 1 / 1 | — |
| `packages/mcp/test/usage/abort-a-tool-call.test.ts` | 1 / 1 | — |
| `packages/mcp/test/usage/answer-a-server-question.test.ts` | 2 / 2 | — |
| `packages/mcp/test/usage/connect-to-a-server.test.ts` | 5 / 5 | — |
| `packages/mcp/test/usage/decide-effects-and-approval.test.ts` | 2 / 2 | — |
| `packages/mcp/test/usage/follow-rounds-of-questions.test.ts` | 2 / 2 | — |
| `packages/mcp/test/usage/handle-an-unavailable-server.test.ts` | 1 / 1 | — |
| `packages/mcp/test/usage/keep-tool-names-apart.test.ts` | 1 / 1 | — |
| `packages/mcp/test/usage/read-tool-results.test.ts` | 3 / 3 | — |
| `packages/mcp/test/usage/recover-a-question-in-a-durable-run.test.ts` | 1 / 1 | — |
| `packages/mcp/test/usage/refuse-a-redirect.test.ts` | 2 / 2 | — |

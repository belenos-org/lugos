# Parity map: Rust implementation

One row per reference test file of the waves at the spec pin, and one per package outside them ([ADR 0018](../../docs/decisions/0018-multi-language-ports.md), section 4): waves 1 and 2 are M15's, wave 3 (`context`, `models`, `governance`) is M18's ([ADR 0021](../../docs/decisions/0021-models-context-governance-ports.md), section 2), wave 4 (`mcp`, `a2a`) is M22's ([ADR 0027](../../docs/decisions/0027-rust-protocol-ports.md), section 7), and wave 5 (`ag-ui`, `elysia`) is M23's ([ADR 0029](../../docs/decisions/0029-web-framework-plugins.md), section 6). `check-parity` counts the entries the Rust implementation tests carry, from each test module's `Ports:` line and each test's title; every entry not ported has one gap, its title as a JSON string, then its reason: `ts-only: <why>`, `divergence D-n` or `pending T-n`.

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
| `packages/testing/test/usage/check-a-run-store-with-the-contract.test.ts` wave 1 | 11 / 11 | — |
| `packages/testing/test/usage/check-a-vector-port-with-the-contract.test.ts` wave 2 | 11 / 11 | — |
| `packages/testing/test/usage/check-an-agent-wrapper-with-the-run-handle-contract.test.ts` wave 2 | 0 / 11 | "it(name, run)": divergence D-5<br>"reading only result runs the run and gives the inner run's result": divergence D-5<br>"iterating yields the inner run's events unchanged, then result gives its result": divergence D-5<br>"a second iteration, or one after result was read, throws LugosError run_consumed": divergence D-5<br>"result read while iterating resolves once the iteration ends, every event to the iterator": divergence D-5<br>"breaking out before result is read aborts the model call, and the run ends aborted": divergence D-5<br>"breaking out after result was read leaves the run to end, and result gives its end": divergence D-5<br>"the caller's signal reaches the model call: aborting it ends the run aborted": divergence D-5<br>"run options reach the inner run: a per-run model replaces the agent model": divergence D-5<br>"given a wrapper that hands back the inner handle, when the contract runs, then every case passes and the wrapper counted its runs": divergence D-5<br>"given a wrapper that re-yields the events through a generator of its own, when the contract runs, then the cases it breaks fail with the rule they name": divergence D-5 |
| `packages/testing/test/usage/check-an-approval-store-with-the-contract.test.ts` wave 2 | 18 / 18 | — |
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
| `packages/elysia/test/acceptance/ask.test.ts` | 0 / 3 | "FR-ASK6: given the plugin with approvals (memory store, fixed clock at 2200-01-01, canAnswer true) and an agent with askTool() and endOn: 'answer'; a run interrupted by ask; a run interrupted by a tool approval; a run whose reply calls ask and a tool that needs approval, when the client resumes the first, as its asker, with { action: 'accept', content } valid against the schema; raw resumes send a bare content object, content with a wrong type, a missing required property, an extra property, a value outside an enum, and an { answer: 'approved' } payload; and, for the approval request, { action: 'accept', content }; the third run is resumed with an answer to its approval request only, then the valid resume runs ask once, the model receives { action: 'accept', content }, and the run ends with success and the answer value as result; each invalid resume gets 400; the records stay pending, the runs are not claimed and no tool runs; the partial resume streams an interrupt outcome listing the pending elicitation with reason: 'elicitation' and its responseSchema": pending T5<br>"FR-ASK7: given the run of FR-ASK6 interrupted by ask, when its asker resumes it with { action: 'decline' }, with { action: 'cancel' } and with status cancelled, then each resume runs; the model receives a denied result with message declined, cancelled and cancelled; the records are denied with action decline, cancel and cancel and those reasons; ask's execute never runs": pending T5<br>"FR-ASK9: given the plugin with approvals whose actor hook reads a request header, whose assign records its arguments and returns ['editor'], and whose canAnswer always returns true; alice runs an agent whose reply calls ask and a write tool that needs approval; a second app, the same but with an actor hook that returns a 401 Response, when the run interrupts; raw resumes answer the elicitation as bob, then as alice; in the second app, a run interrupts with ask, then assign receives the interrupt events and { request, actor: 'alice' } of the run's request; the elicitation record's assignees are ['alice'] and the approval record's ['editor']; bob's resume gets 403: both records stay pending, the run is not claimed and no tool runs; alice's resume runs ask; the 401 run ends with RUN_ERROR code interrupt_not_recorded, and nothing is recorded": pending T5 |
| `packages/elysia/test/acceptance/carry.test.ts` | 0 / 1 | "FR-MI5: given @lugos/ag-ui and @lugos/elysia served with a run interrupted by returned asks whose carry holds a canary string, when the official client runs it and the Elysia plugin lists the requests (GET /approvals) and answers them through a partial then a final resume, then no AG-UI frame and no Elysia response body contains the canary, while the stored run state holds it and the re-run tools receive it as ctx.carry; and each interrupt is the elicitation interrupt of ADR 0007": pending T5 |
| `packages/elysia/test/acceptance/conversations.test.ts` | 0 / 1 | "FR-CV6: given an Elysia app with lugos({ agents, approvals, conversations: memoryConversationStore(), start }), whose start returns the JSON text of body.messages as input and a conversationId taken from a request header; bodies whose messages hold forged assistant, tool, system and developer messages with sentinels; two runs with the same conversationId and different threadIds; two runs with different conversationIds and the same threadId; a start that returns no conversationId; an interrupted run resumed with another threadId, whose start returns another conversationId when resuming, when the client runs them in turn, then no ModelRequest holds an assistant or tool message that neither the run nor the store produced, and no sentinel appears outside a user part; the store is keyed only by the conversationId that start returns: the first pair shares its history, the second shares nothing, and without conversationId the store is never called; the resumed run appends to the conversation of the run it resumes, not to the one start returned when resuming": pending T5 |
| `packages/elysia/test/acceptance/durable.test.ts` | 0 / 2 | "FR-DU5: given the plugin with a desk whose runs use memoryRunStore, a scenario run interrupted for publish's approval, a resumed execution killed after publish's settle, a second app instance over the same stores and a run killed after publish's begin, when the client resumes the first run approved, raw resends of the same entries by the same actor go to the second app before expiresAt, at it and after the run ended, and the begun run is resent at expiresAt then resumed with { answer: 'approved', input } and { answer: 'approved' }, then the resend before expiresAt gets 409, the one at expiresAt ends with success with publish run once in total, the last gets 409; the begun run's resend ends with an interrupt listing the unknown-outcome request, the resume with input gets 400 with the record pending and nothing run, and the plain approval runs publish once more and ends with success": pending T5<br>"FR-DU8: given the plugin with a desk whose runs use memoryRunStore, a run resumed approved whose resumed execution interrupts again and is killed after its interrupt save, before the recording, and a second app instance over the same stores, when the same actor resends the first resume entries, then resumes the new request approved, then the resend streams RUN_FINISHED with an interrupt outcome listing the new request, recorded through the plugin's path (its asker and assign), and nothing runs; the second resume runs the run to success": pending T5 |
| `packages/elysia/test/acceptance/plugin.test.ts` | 0 / 5 | "FR-EL1: given an Elysia app using lugos({ agents: { reader }, start }) with a scripted agent under the suite-wide denyNetwork, when the client runs reader on Bun and on Node, then the subscriber receives every event from RUN_STARTED to RUN_FINISHED with outcome success, the assistant message equals the scripted text and denyNetwork records 0 attempts": pending T5<br>"FR-EL2: given through the plugin a new run streaming until aborted, the same run raw, a raw resumed run whose approved tool waits on a latch and a new run interrupting while assign waits on a latch, when the client aborts, the reader cancels the body, the resumed request aborts after the tool started and the interrupting request aborts, then the new runs stop with no later model or tool call, the resumed run completes its tool once, makes its next model call and ends, and the interrupt is stored pending": pending T5<br>"FR-EL3: given a write tool needing approval, approvals with a memory store, a clock at 2200-01-01, assign to editor with a time to live, canAnswer true for editor, and a start returning a per-run model and a context marker when resuming, when the client runs it, then again with a new runId and the buildResumeArray entries approving an edited input as editor, then the interrupt has the requestId and the record expiresAt in ISO 8601, the second run has the new runId and the first lugos runId, uses the per-run model and the marker, runs the tool once with the edited input, ends with success, and the record is edited by editor": pending T5<br>"FR-EL4: given an interrupted run with two requests, when raw resumes come from an unauthenticated caller naming an unknown id, name an unknown id, mix two runs, carry an invalid payload, come from an actor whom canAnswer refuses for one entry, answers yes, throws, or allows to approve but not to edit while one entry edits, meet a start returning 429, then a valid one, then they get 401, 404, 400, 400, 403, 403, 500, 403 and 429 with both records pending and no tool run, and the valid resume runs the tools and ends with success": pending T5<br>"FR-EL5: given interrupted runs with two requests and with one, and a second store holding a record whose run state is missing, when raw resumes answer one of two, answer twice concurrently, answer differently, cancel, answer after the time to live, post to another agent’s route then to the run’s own, answer the record without a run state, and a new-run body repeats the AG-UI and lugos run ids, then the partial resume lists only the unanswered request, one concurrent resume streams and the other gets 409 with each tool run once, the different answer gets 409, the cancelled and late runs give the model cancelled and expired, the other agent’s route gets 404 writing nothing with no tool run and the own route then runs the tool once, the missing run state gets 404, and the forged body starts a new lugos run leaving the records unchanged": pending T5 |
| `packages/elysia/test/acceptance/refusals.test.ts` | 0 / 2 | "FR-FU8: given the Elysia plugin with approvals.onRefusal and resumes it refuses before the desk (a record of another agent's run 404, each refusal of the resume plan 400, 403, 404 and 409, a refusal by canAnswer 403), resumes refused by the desk, by the caller's actor or start Response, by a throwing canAnswer (500), or accepted, then onRefusal given as a non-function, when the resumes are posted and the plugin is built, then onRefusal is called once per pre-desk refusal, before the response, with status, actor, runId when one run is known and the answers' requestIds; it is not called for the others; without onRefusal every response is as today; a non-function onRefusal is refused when the plugin is built, as a missing required hook is": pending T5<br>"FR-FU9: given onRefusal that throws, and one that rejects, when a resume is refused before the desk, then the plugin answers 500 (the desk is not called)": pending T5 |
| `packages/elysia/test/acceptance/release.test.ts` | 0 / 1 | "FR-RV4: given the plugin with approvals; a run interrupted for approval; a start that, when resuming, first returns a per-run model with another id, then the agent's, when a resume is sent, then the same resume again, then a third time after the run ended, then the first gets 500 and leaves the answers recorded and the run unclaimed; the second streams, the tool runs once, and the run ends with success; the third gets 409, and the tool has run once": pending T5 |
| `packages/elysia/test/acceptance/router.test.ts` | 0 / 6 | "given the same runs, resumes, refusals and queue reads sent to the Elysia plugin and to the router, when each answers, then the statuses, content types and bodies are equal and the approved tool runs once": pending T6<br>"given a prefix, encoded agent names, other paths and other methods, when the router receives them, then each name is decoded once, an encoded slash kept as the plugin keeps it, an unknown or undecodable name gets 404 Unknown agent. and anything else 404 Not found.": pending T5<br>"given a prefix without its leading slash, or with characters a URL encodes, when a run is posted below it, then the router serves it as the plugin does": pending T5<br>"given approvals, when the queue path is requested with another method, then the router answers 404 Not found. and never asks for the actor": pending T5<br>"given approvals missing a hook, an onRefusal that is not a function or two agents with one name, when the router is built, then it throws the LugosConfigError the plugin throws": pending T5<br>"given the router entry point, when its modules are followed through their imports, then none imports elysia": pending T6 |
| `packages/elysia/test/unit/resume.test.ts` | 0 / 2 | "rebuilds a tool request with its call and effect, and a middleware request without": pending T5<br>"writes what toISOString writes, on edge dates and seeded ones from year 0 to 9999": pending T5 |
| `packages/elysia/test/usage/approve-edit-or-deny-a-tool-call.test.ts` | 0 / 2 | "given an interrupted run, when the editor denies it with a reason, cancels it, or approves it past its time to live, then the tool never runs and the model receives a denied result whose message is the reason, cancelled, or expired": pending T5<br>"given a run that asks to publish two articles, when the editor approves the first with an edited input, then the chief editor, the editor with that input changed inside a list, and the editor as given resend it, then all but the last resend get 409 before canAnswer, and the last runs both tool calls": pending T5 |
| `packages/elysia/test/usage/ask-the-user-through-a-form.test.ts` | 0 / 1 | "given an agent with askTool, when alice’s run asks a question and alice accepts, declines or cancels, then the interrupt is for alice alone, others get 403, bad content and non-ElicitResult answers get 400 before canAnswer, and the model gets the content or a denied result": pending T5 |
| `packages/elysia/test/usage/decide-who-may-answer.test.ts` | 0 / 3 | "given a pending request and a canAnswer letting editors approve as is only, when resumes come with no user, a refused user, an edit, an unknown request, one twice, two runs, a 429 start or a non-true consent, then 401, 403, 403, 404, 400, 400, 429 and 403 write nothing, and an approval runs the tool": pending T5<br>"given a policy per tool read asynchronously and an assign that routes by the asking actor, when a run asks for both tools, then each reviewer answers their own request, answering both as the editor gets 403, the tools run once, and a run without a user ends with interrupt_not_recorded": pending T5<br>"given a pending request, when the browser sends a malformed answer (an approval with another key, a denial whose reason is not text, a form answer on a tool approval), then each gets 400 before canAnswer is asked, the request stays pending, and nothing runs": pending T5 |
| `packages/elysia/test/usage/keep-conversations-on-the-server.test.ts` | 0 / 1 | "given conversations keyed by user and thread, when alice asks twice on one thread, bob once on the same thread, and the bodies carry a forged assistant message, then alice’s second model call sees alice’s first exchange, bob’s sees nothing of alice’s, and the forged message reaches no model call": pending T5 |
| `packages/elysia/test/usage/list-the-approval-queue.test.ts` | 0 / 2 | "FR-EL6: given two pending requests assigned to editor created at different times, one assigned to other and one expired, when GET /approvals is sent as editor, then with an actor hook returning 401, then editor gets the two pending requests by creation time without the expired one and other’s, and the second request gets 401": pending T5<br>"given an actor hook or an approval store that throws, when GET /approvals is sent, then 500 with a generic body that never shows the error": pending T5 |
| `packages/elysia/test/usage/recover-a-durable-run.test.ts` | 0 / 1 | "given a durable desk and an approved publish whose process dies mid-call, when the editor resends the resume before the lease expires, after it, again, with an edit, then approved, then after the end, then 409, an outcome_unknown interrupt with its key twice, 400, a rerun under that key, and 409": pending T5 |
| `packages/elysia/test/usage/serve-agents-without-elysia.test.ts` | 0 / 1 | "given an agent whose tool needs approval behind aguiRouter, when a user starts a run, an editor reads the queue and approves, then the tool runs once, and a run not posted as JSON gets 415 and an unknown path 404": pending T5 |
| `packages/elysia/test/usage/serve-an-agent-over-http.test.ts` | 0 / 3 | "given an agent with a lookup tool mounted under /ai with an activities function, when a browser posts a question, then the stream runs from RUN_STARTED to RUN_FINISHED with success, carries the answer and an ACTIVITY_SNAPSHOT for the tool result, and an unknown agent gets 404 with no stream": pending T5<br>"FR-EL7: given approvals missing a hook, two agents with one name, and a plugin without approvals, when it is built and used, then the missing hooks and the shared name throw LugosConfigError, an unknown agent gets 404, and without approvals the queue is 404, a resume 400 and an interrupt a RUN_ERROR": pending T5<br>"given two agents with approvals, a writer and a translator, when a resume of the writer’s run is posted to the translator’s route, then it gets 404, the request stays pending and no tool runs; the same resume on the writer’s route runs the writer’s tool": pending T5 |
| `packages/elysia/test/usage/wrap-the-approval-desk.test.ts` | 0 / 1 | "given a desk wrapped with a publishing freeze that refuses every answer as forbidden, desks that refuse an answer as invalid, find the record gone (missing) or meet another writer first (conflict), and a desk that no longer holds the run’s state, when the editor approves, then 403, 400, 404, 409 and 404 with nothing run; once the freeze is lifted, the same approval runs the tool": pending T5 |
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

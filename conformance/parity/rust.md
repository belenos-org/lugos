# Parity map: Rust implementation

One row per reference test file of the waves at the spec pin, and one per package outside them ([ADR 0018](../../docs/decisions/0018-multi-language-ports.md), section 4): waves 1 and 2 are M15's, wave 3 (`context`, `models`, `governance`) is M18's ([ADR 0021](../../docs/decisions/0021-models-context-governance-ports.md), section 2), and wave 4 (`mcp`, `a2a`) is M22's ([ADR 0027](../../docs/decisions/0027-rust-protocol-ports.md), section 7). `check-parity` counts the entries the Rust implementation tests carry, from each test module's `Ports:` line and each test's title; every entry not ported has one gap, its title as a JSON string, then its reason: `ts-only: <why>`, `divergence D-n` or `pending T-n`.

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
| `packages/otel/test/acceptance/carrier.test.ts` | 2 / 2 | — |
| `packages/otel/test/acceptance/conventions.test.ts` | 1 / 1 | — |
| `packages/otel/test/acceptance/disabled.test.ts` | 1 / 1 | — |
| `packages/otel/test/acceptance/evaluation-event.test.ts` | 1 / 1 | — |
| `packages/otel/test/acceptance/evaluation-redact.test.ts` | 2 / 2 | — |
| `packages/otel/test/acceptance/media.test.ts` | 1 / 1 | — |
| `packages/otel/test/acceptance/metrics.test.ts` | 3 / 3 | — |
| `packages/otel/test/acceptance/prompt-and-usage.test.ts` | 2 / 2 | — |
| `packages/otel/test/acceptance/redact.test.ts` | 1 / 1 | — |
| `packages/otel/test/acceptance/tool-usage.test.ts` | 1 / 1 | — |
| `packages/otel/test/unit/fold.test.ts` | 1 / 1 | — |
| `packages/otel/test/usage/attach-caller-identity.test.ts` | 1 / 1 | — |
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
| `packages/testing/test/contracts/run-store-contract.test.ts` wave 1 | 1 / 1 | — |
| `packages/testing/test/contracts/store-cases.test.ts` wave 2 | 4 / 5 | "fails the create case for a store whose loaded journal holds class instances, which JSON data cannot hold": divergence D-10 |
| `packages/testing/test/usage/check-a-conversation-store-with-the-contract.test.ts` wave 1 | 8 / 8 | — |
| `packages/testing/test/usage/check-a-managed-store-with-the-lifecycle-contracts.test.ts` wave 2 | 13 / 13 | — |
| `packages/testing/test/usage/check-a-model-port-with-the-contract.test.ts` wave 1 | 8 / 10 | "abort: with a signal aborted by abort() before the model call, iteration rejects with that reason, unwrapped, before any text-delta or tool-call part": ts-only: the rejection with an AbortSignal's reason is the JavaScript runtime's; a Rust model call has no signal and is aborted by dropping its stream (divergence D-3)<br>"given an adapter that parses the tool-call input instead of passing the text through, when the contract runs, then only the tool-call case fails, with the rule it broke": ts-only: a Rust tool call's input is a String, so an adapter cannot yield a parsed object: the type checker refuses the bug this test plants |
| `packages/testing/test/usage/check-a-prompt-source-with-the-contract.test.ts` wave 2 | 9 / 10 | "abort: a fetch with an aborted signal rejects with signal.reason, unwrapped": divergence D-3 |
| `packages/testing/test/usage/check-a-run-store-with-the-contract.test.ts` wave 1 | 11 / 11 | — |
| `packages/testing/test/usage/check-a-vector-port-with-the-contract.test.ts` wave 2 | 11 / 11 | — |
| `packages/testing/test/usage/check-an-approval-store-with-the-contract.test.ts` wave 2 | 18 / 18 | — |
| `packages/testing/test/usage/draw-repeatable-random-values.test.ts` wave 1 | 3 / 3 | — |
| `packages/testing/test/usage/forbid-network-access-in-tests.test.ts` wave 1 | 5 / 6 | "given a runtime without EventSource, when a denial is installed and restored, then EventSource is absent again": ts-only: Rust has no EventSource, nor any other ambient network global for a denial to install or remove; a denial is a transport the caller passes |
| `packages/testing/test/usage/keep-conversations-per-tenant-in-memory.test.ts` wave 2 | 1 / 1 | — |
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
| `packages/a2a/test/acceptance/connect.test.ts` | 0 / 1 | "FR-A2A2: given cards whose only JSONRPC interface is on another origin (https://elsewhere.test), on http instead of https for an https URL, and on another port; the first with origins: [https://elsewhere.test]; cards with only an HTTP+JSON interface, with a JSONRPC interface at protocol version 0.3, answered with 404 or with a redirect (307) to another origin; cards not valid for lugos (ADR 0011, section 7): a JSON array, a card without name, a card without supportedInterfaces, a selected interface whose url is not absolute; a fetch that rejects; invalid options (url not absolute, no fetch, an origins entry that is not an origin, maxRounds: 0); headers returning A2A-Version and content-type; a connected tool whose headers callback returns a2a-version on its second read, when connectA2a is called, and with origins and the last connection a run calls the tool, then the three cross-origin cards reject with LugosConfigError naming the endpoint’s origin, and no request reaches it; with origins, the connection resolves and the tool call’s SendMessage goes to the listed origin; the unusable and invalid cards, the redirect and the rejecting fetch reject with LugosError code a2a_unavailable; every recorded request, the card’s and every SendMessage included, has redirect: error, and no request follows the redirect; the invalid options reject with LugosConfigError before any request; each reserved header makes connectA2a reject with LugosConfigError naming it, and the later read ends the tool call tool_failed with no SendMessage": pending T5 |
| `packages/a2a/test/acceptance/durable.test.ts` | 0 / 2 | "FR-A2A9: given @lugos/hitl’s desk with memoryApprovalStore and runs: { store: memoryRunStore(), ... }; a durable run whose (external) A2A tool asks once; the interrupt recorded and answered approved through the desk; a second process with a new connection acting on desk.resumeOptions, when the second process runs, then it ends end with the task’s value; the server saw exactly one first message and one follow-up, on the same task; the run record’s state holds the request’s carry and the approval record does not": pending T5<br>"FR-A2A10: given a durable run whose save port stops answering at the tool’s settle after its first SendMessage reached the server (the process dies); the same after the round-1 follow-up of FR-A2A7 reached it, when each is recovered and its unknown-outcome request is answered approved, then each recovery ends interrupted with an unknown-outcome request for the tool’s key; approved, execute runs once more and sends one SendMessage whose messageId equals the first message’s, <key>:0, with no taskId or contextId": pending T5 |
| `packages/a2a/test/acceptance/execute.test.ts` | 0 / 3 | "FR-A2A3: given the connected tool and a script calling it with { message: tck-complete-task weather }, on a server whose executor completes the task with a text artifact and a data artifact, when the run executes it, then the run ends end; the model’s next request holds the value { text, data, taskId, contextId } with the artifact’s text, the data part’s value and the task’s ids as the server recorded them; the one SendMessage request is a POST to the interface URL with method SendMessage, A2A-Version: 1.0, the headers values, and a message with role ROLE_USER, one part { text: tck-complete-task weather }, messageId <idempotencyKey>:0, no taskId or contextId, and configuration.returnImmediately absent or false": pending T5<br>"FR-A2A4: given scripts calling the tool with: tck-message-response (a direct message with a text and a data part); tck-reject-task, tck-fail-task, an executor that throws, tck-cancel-task and tck-auth-required, each with a status message; a hand-written server answering a blocking SendMessage with a task in TASK_STATE_WORKING; a server answering a JSON-RPC error; a 500 with a text body; inputs { message: 3 } and {}, when the runs execute them, then the direct message is a value { text, data } with no taskId; each failing state, the thrown executor (a FAILED task) and AUTH_REQUIRED give a tool_failed error naming the state and holding the status text; WORKING gives a tool_failed error holding the taskId, and no other request follows; the JSON-RPC error gives a tool_failed error naming the error; the 500 gives a tool_failed error; the invalid inputs give input_invalid errors and send no request; every run continues to its next step; nothing throws": pending T5<br>"FR-A2A5: given a tool call in flight on tck-wait (the executor waits; the test fetch honours the Request’s signal) when the run’s signal aborts; the same during a resumed round, the taskId known; connection.tool.execute called directly with valid input and a ctx.signal already aborted, when the runs are aborted; execute runs, then the SendMessage request’s signal is aborted and the run ends aborted; no CancelTask or other request follows in either case; the direct execute rejects with exactly the signal’s reason and sends no SendMessage": pending T5 |
| `packages/a2a/test/acceptance/import.test.ts` | 0 / 1 | "FR-A2A11: given a fresh module scope, the suite-wide denyNetwork, a connection with effect: read, and one with needsApproval: true, when @lugos/a2a is imported, connectA2a is called and runs call each tool, then the import adds no globalThis key, starts no timer and calls no fetch; denyNetwork records 0 attempts across connection and runs (the only fetch called is the caller’s); effect: read gives a read tool and needsApproval: true makes the first tool call interrupt for approval before any SendMessage": pending T5 |
| `packages/a2a/test/acceptance/rounds.test.ts` | 0 / 3 | "FR-A2A6: given the server’s executor answering tck-input-required with TASK_STATE_INPUT_REQUIRED and the status message Which city?, and another answering it with a status message holding only a data part, when a run calls the tool, then the run ends interrupted with one request holding elicitation { message: Which city?, requestedSchema } with ADR 0011, section 9’s form, and carry { taskId, contextId, round: 1 } with the server’s ids; the form passes @lugos/hitl’s parseElicitation; no tool result reached the model; the second gives the message The remote agent weather needs more input.": pending T5<br>"FR-A2A7: given the interrupt of FR-A2A6, when its state goes through JSON, a new connectA2a and a new agent are built, and the run is resumed approved with content: { reply: Paris }, then one new SendMessage is sent, with the task’s taskId and contextId, role ROLE_USER, one part { text: Paris } and messageId <idempotencyKey>:1; the executor saw it on the same task; the task completes, the model’s next request holds the value, and the run ends end": pending T5<br>"FR-A2A8: given tck-multi-turn (ACTS CORE-MULTI-001: two asks, then completion); the same with maxRounds: 1; the interrupt of FR-A2A6 resumed denied with a reason; the same resumed approved with contents { reply: 3 }, {}, { reply: x, other: 1 } and Paris, written to the state without the desk; the same resumed approved with { reply: Paris } after its request’s carry was replaced in the state by { taskId: 1, contextId: c, round: 1 }, { taskId: t, round: 1 } and { taskId: t, contextId: c, round: 0.5 }, when the runs resume each time they interrupt, then multi-turn completes after two resumes, with messageIds <key>:0, <key>:1 and <key>:2 on the same task and round 1 then 2 in the carries; with maxRounds: 1 the second ask ends the tool call tool_failed with no interrupt; the denial reaches the model as denied and no request is sent; each invalid content ends the tool call input_invalid and each malformed carry ends it tool_failed, and no request is sent": pending T5 |
| `packages/a2a/test/conformance/client-parse.test.ts` | 0 / 1 | "FR-ACF2: given the golden payloads of CLIENT-PARSE-001 to -006, each served byte for byte except the adaptations the fixture of FR-ACF1 lists for it, by a hand-written wire fixture after a fixed card, when a run calls the tool once per payload, then 001 (a completed task) and 003 give values holding the artifacts’ text and the task’s ids; 002 (a direct message) a value without taskId; 004 (a JSON-RPC error envelope) a tool_failed error naming the error; 005 (INPUT_REQUIRED with a status message) an interrupt whose message is the status text; 006 (text, data, raw and url parts) a value whose text, data and files hold the parts in order, the url part by reference and the raw part as { filename?, mediaType?, bytes } with its byte count and no content": pending T5 |
| `packages/a2a/test/conformance/fixture.test.ts` | 0 / 1 | "FR-ACF1: given a vendored fixture of the A2A client tests and requirements, with their sources (ACTS, draft, a2aproject/a2a-itk at 604239c697, scenarios/acts/client-parsing.acts.yaml, mirrored from the open pull requests #1882 and #2227 of a2aproject/A2A; the TCK, a2aproject/a2a-tck at 5e6f37c2d3, tck/requirements/versioning.py and agent_card.py), when the fixture is read, then it lists CLIENT-PARSE-001 to -006, CLIENT-CAP-001, CORE-MULTI-001, VER-CLIENT-001, VER-CLIENT-002 and CARD-CLIENT-001 as applicable, each marked draft or released and with the criterion whose test ports it, CLIENT-AUTH-001 as not applicable with its reason, and each adaptation named on its entry": pending T5 |
| `packages/a2a/test/conformance/versions.test.ts` | 0 / 1 | "FR-ACF3: given VER-CLIENT-001, VER-CLIENT-002, CARD-CLIENT-001 and CLIENT-CAP-001 on the server, a served card whose interface declares protocolVersion 1.0.1 and tenant t1, the SDK handler built on the same card declaring 1.0 (the adaptation of FR-ACF1), and a card with no tenant, when connectA2a and runs that complete a task, ask and are resumed until completion, are aborted in flight, and end on a failed task, then every recorded request, the card request and the resumed round included, carries A2A-Version exactly 1.0; the 1.0.1 interface is selected; with t1, every JSON-RPC request’s params.tenant is t1, and without, none holds tenant; every JSON-RPC method these runs sent is SendMessage": pending T5 |
| `packages/a2a/test/unit/imports.test.ts` | 0 / 2 | "carries NFR-4 of M7: imports only @a2a-js/sdk/client, @a2a-js/sdk and @a2a-js/sdk/errors outside lugos, and no node:* module": pending T5<br>"carries NFR-4 of M7: reads every import form, so a node:* import or a server entry would be caught": pending T5 |
| `packages/a2a/test/usage/answer-a-remote-agent-question.test.ts` | 0 / 2 | "given a remote task that asks which city, then asks again without text, when each interrupted run is stored and resumed in another process with the person’s reply, then each reply goes to the same task and the model gets the completed booking; with maxRounds: 1 the second ask ends the tool call tool_failed": pending T5<br>"given a question, when the person denies it, answers with more than a reply, or the stored state was altered, then the tool call ends denied, input_invalid or tool_failed and nothing more is sent": pending T5 |
| `packages/a2a/test/usage/approve-before-a-message-is-sent.test.ts` | 0 / 1 | "given a tool connected with your needsApproval policy, when the model asks a question and then books, then the question goes out at once, the booking waits for approval with nothing sent, and once approved it goes out; with effect: read the approval request declares read": pending T5 |
| `packages/a2a/test/usage/connect-to-a-remote-agent.test.ts` | 0 / 4 | "FR-A2A1: given a server with a two-skill card and one under a path, when connectA2a connects with a name, without, with a.b, and to the second without, then the first gives an external tool from its card after one GET with headers, bad names reject, and the second’s tool has the card’s name": pending T5<br>"given a card with several interfaces, no description, a skill with an empty name and one without a description, when connectA2a connects with a URL object, then the first JSON-RPC 1.0 interface is selected, the empty-named skill is skipped, and the other is listed by name alone": pending T5<br>"given a card that cannot be read or offers no JSON-RPC interface at A2A 1.0, when connectA2a connects, then it rejects with LugosError code a2a_unavailable": pending T5<br>"given invalid options, when connectA2a is called, then it rejects with LugosConfigError before any request": pending T5 |
| `packages/a2a/test/usage/delegate-a-task-to-a-remote-agent.test.ts` | 0 / 2 | "given a remote agent that completes the task with text, data and file artifacts, when the model calls its tool, named and described after the card with one message as input, then the model gets the text joined by lines, the data values, the files by reference or size, and the task’s ids": pending T5<br>"given a completed task without artifacts, or a direct message instead of a task, when the model calls the tool, then the value is the status message’s parts, or the message’s parts without task ids": pending T5 |
| `packages/a2a/test/usage/handle-a-failed-remote-task.test.ts` | 0 / 1 | "given a remote task that ends failed, rejected, canceled or needing credentials, one still submitted or working, a JSON-RPC error, an HTTP 500, and a model input without a string message, when the model calls the tool, then it receives tool_failed naming the state with the agent’s status text, the task id, or the error, and input_invalid with nothing sent; every run goes on": pending T5 |
| `packages/a2a/test/usage/keep-messages-on-the-agents-origin.test.ts` | 0 / 1 | "given cards whose endpoint is on another host, subdomain, scheme or port, one on an origin you listed, and a card answered with a redirect, when connectA2a connects and a run calls the tool, then the unlisted origins are refused with LugosConfigError naming them and nothing is sent there, the message goes to the listed origin, and no redirect is followed": pending T5 |
| `packages/a2a/test/usage/send-credentials-with-each-request.test.ts` | 0 / 1 | "given a headers callback whose token rotates, when connecting and calling the tool twice, then each request carries the token read for it; a callback returning A2A-Version or Content-Type is refused with LugosConfigError at connection, and with tool_failed when a later read returns one, and nothing is sent": pending T5 |
| `packages/a2a/test/usage/stop-a-delegated-task.test.ts` | 0 / 1 | "given a remote agent that has not answered yet, when the run’s signal aborts during the first message or during the person’s reply to a remote question, or your own code aborts execute, then the request in flight is aborted, the run ends aborted, execute rejects with exactly the signal’s reason (Regression: M7 judge, F2), and no CancelTask or other request is sent": pending T5 |
| `packages/a2ui` | 0 / 14 | "*": out-of-scope |
| `packages/ag-ui` | 0 / 42 | "*": out-of-scope |
| `packages/elysia` | 0 / 31 | "*": out-of-scope |
| `packages/mcp/test/conformance/fixture.test.ts` | 0 / 1 | "FR-CF1: given a vendored fixture of the 2026-07-28 client scenarios and their checks, with its source (@modelcontextprotocol/conformance 0.2.0-alpha.12, requirements/2026-07-28.yaml and each scenario’s checks), when the fixture is read, then it lists the seven non-auth scenarios as applicable, each with the criterion whose test ports it and its checks, and every other required scenario as not applicable with its reason": pending T4 |
| `packages/mcp/test/conformance/http-headers.test.ts` | 0 / 1 | "FR-CF4: given the http-standard-headers, http-custom-headers and http-invalid-tool-headers scenarios reproduced on the official server SDK, when connectMcp connects and runs call the tools, then every check holds on the recorded raw requests’ headers and the tools with invalid header declarations are not among the listed tools": pending T4 |
| `packages/mcp/test/conformance/json-schema-ref.test.ts` | 0 / 1 | "FR-CF5: given the json-schema-ref-no-deref scenario, a tool whose inputSchema holds a $ref to a URL, when connectMcp lists it and a run’s model receives and calls it, then the model’s tool definition holds the $ref unchanged and no request is made to its URL, as the recorded requests and denyNetwork show": pending T4 |
| `packages/mcp/test/conformance/request-state.test.ts` | 0 / 1 | "FR-CF3: given the sep-2322-client-request-state scenario, reproduced on the server, when runs are resumed approved, two of them in parallel, then every check of the scenario holds: the exact requestState echo, a new id, no requestState when absent, the parallel retries isolated, an answer without resultType never retried; that answer ends the call tool_failed": pending T4 |
| `packages/mcp/test/conformance/tools-call.test.ts` | 0 / 1 | "FR-CF2: given the tools_call and request-metadata scenarios reproduced on the official server SDK, when connectMcp connects and a run calls a tool, then every check of both scenarios in the fixture holds on the recorded requests and results": pending T4 |
| `packages/mcp/test/unit/distinct-ids.test.ts` | 0 / 1 | "tags request ids and cancellations, restores response ids, and passes everything else through to the inner transport": pending T4 |
| `packages/mcp/test/unit/rounds.test.ts` | 0 / 2 | "ends with tool_failed for a carry lugos did not write": pending T4<br>"ends with input_invalid when an approved answer has no content": pending T4 |
| `packages/mcp/test/unit/tools.test.ts` | 0 / 1 | "keeps a JSON inputSchema verbatim and refuses one that is not JSON, naming the tool": pending T4 |
| `packages/mcp/test/usage/abort-a-tool-call.test.ts` | 0 / 1 | "FR-MCP5: given a tool call in flight when the run’s signal aborts, when the run is aborted, then the tools/call request’s signal is aborted and the run ends aborted": pending T4 |
| `packages/mcp/test/usage/answer-a-server-question.test.ts` | 0 / 2 | "FR-MCP6: given a server whose tool asks one form question with a requestState, when a new connection resumes the run from JSON approved, then it ends end, the retry carries the answer under its key with that requestState and its own JSON-RPC id, and a resume after the state expired gives tool_failed": pending T4<br>"FR-MCP8: given a resumed approval whose content fails the server’s form (written to the state without the desk), when the run resumes, then the model receives an input_invalid error and no retry is sent; resumed denied with a reason instead, the model receives a denied error carrying that reason and the server is not called again": pending T4 |
| `packages/mcp/test/usage/connect-to-a-server.test.ts` | 0 / 5 | "FR-MCP1: given a server listing three tools over two pages, one with an outputSchema, when connectMcp connects with headers and a prefix and a run calls it, then tools are prefixed with the server’s descriptions and inputSchemas, the model gets the structuredContent as is, and requests carry headers": pending T4<br>"given an IdGen and the url given as a URL object, when two connections are made, then every request goes to that URL and each connection tags every JSON-RPC request id with its own lugos-<id>: prefix": pending T4<br>"given a closed connection, when a run calls one of its tools, then the model receives a tool_failed error and nothing is sent to the server": pending T4<br>"given options lugos cannot use (maxRounds 0, negative or fractional, a URL that does not parse), when connectMcp is called, then it rejects with LugosConfigError and sends nothing": pending T4<br>"given the types of @lugos/mcp, when an application writes its options, then fetch and url are required and the connection holds plain core Tools": pending T4 |
| `packages/mcp/test/usage/decide-effects-and-approval.test.ts` | 0 / 2 | "FR-MCP2: given a server declaring each combination of annotations, when connectMcp lists it with each trust, effects and needsApproval, then untrusted tools are external, trusted ones follow their hints, effects wins, an unknown effects key is refused, and hooks see McpToolInfo without the prefix": pending T4<br>"given the McpToolInfo type, when an option reads it, then the name is a string and the annotations are always present, possibly empty": pending T4 |
| `packages/mcp/test/usage/follow-rounds-of-questions.test.ts` | 0 / 2 | "FR-MCP7: given servers asking two questions at once, a bare requestState, too many rounds, a URL-mode question, a sampling request and a nested form, when runs answer each interrupt, then questions come in key order and go back under their keys, the bare state is retried, the rest give tool_failed": pending T4<br>"given a server that keeps answering input_required and no maxRounds, when a run calls its tool, then lugos sends 10 rounds and the 11th input_required ends the tool call with tool_failed": pending T4 |
| `packages/mcp/test/usage/handle-an-unavailable-server.test.ts` | 0 / 1 | "FR-MCP9: given a fresh module scope, a server that speaks only 2025-11-25 and an unreachable URL (a fetch that rejects), when @lugos/mcp is imported and connectMcp is called, then the import adds no globalThis key, starts no timer and calls no fetch; both connections reject with LugosError code mcp_unavailable; the only fetch called is the caller’s": pending T4 |
| `packages/mcp/test/usage/keep-tool-names-apart.test.ts` | 0 / 1 | "FR-MCP3: given a tool named a.b, a prefix making a name over 64 characters and a name listed twice, when connectMcp lists them, then each throws LugosConfigError naming the tool; a.b dropped by include and a 64-character name connect, and a clash with a local tool makes defineAgent throw": pending T4 |
| `packages/mcp/test/usage/read-tool-results.test.ts` | 0 / 3 | "FR-MCP4: given tools returning structuredContent, only content, isError: true, and one whose server handler throws, when a run calls them, then the model receives the structured content, the content array, a tool_failed error with the isError text, and a tool_failed error with the handler’s error message, and the run ends end": pending T4<br>"given a model that calls a tool with arguments that are not a JSON object, when the run executes it, then the model receives an input_invalid error and nothing is sent to the server; an object reaches the handler of a tool registered with an input schema as its arguments": pending T4<br>"given isError results with several text parts and with an image only, when a run calls them, then the model receives tool_failed errors whose message is the text parts on separate lines, or a fixed message when there is no text": pending T4 |
| `packages/mcp/test/usage/recover-a-question-in-a-durable-run.test.ts` | 0 / 1 | "FR-MCP10: given a durable run on the hitl desk whose external MCP tool asks once, approved, and a process killed after the retry’s begin, when a second process resumes it, then it ends interrupted with an unknown-outcome request, the server ran the tool twice, and only the run record holds the carry": pending T4 |

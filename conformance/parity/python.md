# Parity map: Python implementation

One row per reference test file of the waves at the spec pin, and one per package outside them ([ADR 0018](../../docs/decisions/0018-multi-language-ports.md), section 4): waves 1 and 2 are M15's, wave 3 (`context`, `models`, `governance`) is M18's ([ADR 0021](../../docs/decisions/0021-models-context-governance-ports.md), section 2), wave 4 (`a2ui`, `ag-ui`, `elysia`, `mcp`, `a2a`; `elysia`'s entries ported by `python/ag-ui/tests`, and by `python/fastapi/tests` for the two that compare the router with the plugin) is M19's ([ADR 0024](../../docs/decisions/0024-python-protocol-ports.md), section 5). `check-parity` counts the entries the Python implementation tests carry, from each test module's `Ports:` line and each test's title; every entry not ported has one gap, its title as a JSON string, then its reason: `ts-only: <why>`, `divergence D-n` or `pending T-n`.

Divergences that no entry shows: D-62, the cases `tool-gone-approved`, `tool-gone-begun` and `tool-gone-settled` of `conformance/fixtures/retries/`, and D-63, the cases `rerun-refuses`, `rerun-throws`, `retry-throws`, `tool-now-read` and `tool-now-end`, which are recorded from the reference and which Python does not resume like it yet ([divergences](../divergences.md)).

| Reference file | Ported | Gaps |
|---|---|---|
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
| `packages/a2ui/test/acceptance/messages.oracle.test.ts` | 2 / 2 | — |
| `packages/a2ui/test/usage/check-a-surface-before-rendering.test.ts` | 4 / 4 | — |
| `packages/a2ui/test/usage/describe-properties-with-the-schema-subset.test.ts` | 1 / 1 | — |
| `packages/a2ui/test/usage/let-the-model-repair-an-invalid-interface.test.ts` | 2 / 2 | — |
| `packages/a2ui/test/usage/read-a-closed-catalogue.test.ts` | 3 / 3 | — |
| `packages/a2ui/test/usage/send-only-valid-surfaces-to-the-client.test.ts` | 2 / 2 | — |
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
| `packages/core/test/acceptance/returned-ask.test.ts` | 5 / 5 | — |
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
| `packages/core/test/usage/cancel-a-run.test.ts` | 6 / 6 | — |
| `packages/core/test/usage/continue-a-conversation.test.ts` | 1 / 1 | — |
| `packages/core/test/usage/end-a-run-with-an-answer-tool.test.ts` | 5 / 5 | — |
| `packages/core/test/usage/guard-steps-with-middleware.test.ts` | 7 / 7 | — |
| `packages/core/test/usage/handle-a-run-that-stops-early.test.ts` | 9 / 9 | — |
| `packages/core/test/usage/keep-provider-data-between-model-calls.test.ts` | 2 / 2 | — |
| `packages/core/test/usage/limit-the-tokens-of-a-run.test.ts` | 6 / 6 | — |
| `packages/core/test/usage/make-a-run-durable.test.ts` | 6 / 6 | — |
| `packages/core/test/usage/read-the-cache-and-reasoning-tokens-of-a-run.test.ts` | 1 / 1 | — |
| `packages/core/test/usage/return-an-image-from-a-tool.test.ts` | 2 / 2 | — |
| `packages/core/test/usage/return-structured-output.test.ts` | 2 / 4 | "given a schema library value that gives both a validator and its JSON Schema, when it is the output, then its draft-2020-12 JSON Schema is sent and the output is typed from it": ts-only: a schema library value converted through Standard JSON Schema, and an output type inferred from it; a Python `OutputSchema` takes the JSON Schema and the validator as they are<br>"given an output whose JSON Schema is not an object, or a JSON Schema without a validator, when the agent is defined, then it is refused": ts-only: a Standard JSON Schema conversion that gives a non-object, and a compile-time error for a schema without a validator; a Python `OutputSchema` requires both, which pyright checks |
| `packages/core/test/usage/rewrite-a-model-request-before-it-is-sent.test.ts` | 2 / 2 | — |
| `packages/core/test/usage/run-with-the-users-own-model.test.ts` | 1 / 1 | — |
| `packages/core/test/usage/search-documents-through-a-vector-port.test.ts` | 2 / 2 | — |
| `packages/core/test/usage/send-an-image-or-a-pdf-to-a-model.test.ts` | 2 / 2 | — |
| `packages/core/test/usage/stream-a-run-to-a-client.test.ts` | 4 / 4 | — |
| `packages/core/test/usage/transcribe-a-voice-message.test.ts` | 1 / 1 | — |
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
| `packages/evals/test/acceptance/cases-from-runs.test.ts` | 5 / 5 | — |
| `packages/evals/test/acceptance/comparison.test.ts` | 1 / 1 | — |
| `packages/evals/test/acceptance/default-report.test.ts` | 1 / 1 | — |
| `packages/evals/test/acceptance/feedback.test.ts` | 1 / 1 | — |
| `packages/evals/test/acceptance/heuristics.test.ts` | 1 / 1 | — |
| `packages/evals/test/acceptance/judges.test.ts` | 5 / 5 | — |
| `packages/evals/test/acceptance/media-judge.test.ts` | 1 / 1 | — |
| `packages/evals/test/acceptance/online.test.ts` | 5 / 5 | — |
| `packages/evals/test/acceptance/run-handle-contract.test.ts` | 9 / 9 | — |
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
| `packages/governance/test/acceptance/run-handle-contract.test.ts` | 9 / 9 | — |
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
| `packages/hitl/test/acceptance/managed-stores.test.ts` | 8 / 8 | — |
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
| `packages/models/test/acceptance/cached-model-keys.test.ts` | 2 / 2 | — |
| `packages/models/test/acceptance/cached-model.test.ts` | 15 / 15 | — |
| `packages/models/test/acceptance/cached-prompt-source.test.ts` | 23 / 23 | — |
| `packages/models/test/acceptance/fallback-model.test.ts` | 20 / 20 | — |
| `packages/models/test/acceptance/model-port-contract.test.ts` | 1 / 1 | — |
| `packages/models/test/acceptance/prompt-cache-keys.test.ts` | 3 / 3 | — |
| `packages/models/test/acceptance/rate-limited.test.ts` | 5 / 5 | — |
| `packages/models/test/acceptance/routed-model.test.ts` | 2 / 2 | — |
| `packages/models/test/usage/fall-back-to-another-model.test.ts` | 3 / 3 | — |
| `packages/models/test/usage/read-a-prompt-through-a-cache.test.ts` | 2 / 2 | — |
| `packages/models/test/usage/replay-a-cached-reply.test.ts` | 2 / 2 | — |
| `packages/models/test/usage/route-each-model-call-to-a-model-you-choose.test.ts` | 2 / 2 | — |
| `packages/models/test/usage/wait-for-your-rate-limiter.test.ts` | 2 / 2 | — |
| `packages/otel/test/acceptance/adapter-exceptions.test.ts` | 5 / 5 | — |
| `packages/otel/test/acceptance/carrier.test.ts` | 2 / 2 | — |
| `packages/otel/test/acceptance/conventions.test.ts` | 1 / 1 | — |
| `packages/otel/test/acceptance/disabled.test.ts` | 1 / 1 | — |
| `packages/otel/test/acceptance/evaluation-event.test.ts` | 1 / 1 | — |
| `packages/otel/test/acceptance/evaluation-redact.test.ts` | 2 / 2 | — |
| `packages/otel/test/acceptance/media.test.ts` | 1 / 1 | — |
| `packages/otel/test/acceptance/metrics.test.ts` | 3 / 3 | — |
| `packages/otel/test/acceptance/prompt-and-usage.test.ts` | 2 / 2 | — |
| `packages/otel/test/acceptance/redact.test.ts` | 1 / 1 | — |
| `packages/otel/test/acceptance/run-handle-contract.test.ts` | 9 / 9 | — |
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
| `packages/provider-http/test/acceptance/responses.test.ts` | 15 / 15 | — |
| `packages/provider-http/test/acceptance/transcription.test.ts` | 1 / 1 | — |
| `packages/provider-http/test/conformance/live-replay.test.ts` | 5 / 5 | — |
| `packages/provider-http/test/conformance/responses-live-replay.test.ts` | 5 / 5 | — |
| `packages/provider-http/test/endpoints/caller-identity.test.ts` | 1 / 1 | — |
| `packages/provider-http/test/endpoints/credentials.test.ts` | 1 / 1 | — |
| `packages/provider-http/test/endpoints/redirects.test.ts` | 1 / 2 | "FR-PMD20: given the provider’s %s model in a browser, whose fetch answers an opaque redirect under redirect: manual, with maxRetries 1, when it is called, then one request is sent and the call fails with a ProviderError provider_error of status 0, not retryable": divergence D-53 |
| `packages/provider-http/test/usage/add-body-fields-to-model-calls.test.ts` | 5 / 5 | — |
| `packages/provider-http/test/usage/bound-a-model-call-in-time.test.ts` | 5 / 5 | — |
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
| `packages/provider-http/test/usage/supply-credentials-at-each-request.test.ts` | 8 / 8 | — |
| `packages/provider-http/test/usage/transcribe-audio.test.ts` | 4 / 4 | — |
| `packages/provider-http/test/usage/use-a-provider-prompt-cache.test.ts` | 2 / 2 | — |
| `packages/rag/test/usage/check-a-listable-vector-store-with-the-contract.test.ts` | 1 / 1 | — |
| `packages/rag/test/usage/chunk-a-markdown-document.test.ts` | 5 / 5 | — |
| `packages/rag/test/usage/cite-only-retrieved-passages.test.ts` | 6 / 6 | — |
| `packages/rag/test/usage/give-the-model-a-search-tool.test.ts` | 4 / 4 | — |
| `packages/rag/test/usage/index-documents.test.ts` | 6 / 6 | — |
| `packages/rag/test/usage/restrict-retrieval-with-a-mandatory-filter.test.ts` | 3 / 3 | — |
| `packages/rag/test/usage/retrieve-passages.test.ts` | 5 / 5 | — |
| `packages/testing/test/contracts/conversation-parts.test.ts` wave 2 | 1 / 1 | — |
| `packages/testing/test/contracts/lifecycle-cases.test.ts` wave 2 | 6 / 6 | — |
| `packages/testing/test/contracts/listable-vector-port-cases.test.ts` wave 2 | 4 / 4 | — |
| `packages/testing/test/contracts/model-port-cases.test.ts` wave 1 | 9 / 9 | — |
| `packages/testing/test/contracts/prompt-source-cases.test.ts` wave 2 | 1 / 1 | — |
| `packages/testing/test/contracts/run-handle-cases.test.ts` wave 2 | 2 / 2 | — |
| `packages/testing/test/contracts/run-store-contract.test.ts` wave 1 | 1 / 1 | — |
| `packages/testing/test/contracts/store-cases.test.ts` wave 2 | 5 / 5 | — |
| `packages/testing/test/usage/check-a-conversation-store-with-the-contract.test.ts` wave 1 | 8 / 8 | — |
| `packages/testing/test/usage/check-a-managed-store-with-the-lifecycle-contracts.test.ts` wave 2 | 13 / 13 | — |
| `packages/testing/test/usage/check-a-model-port-with-the-contract.test.ts` wave 1 | 10 / 10 | — |
| `packages/testing/test/usage/check-a-prompt-source-with-the-contract.test.ts` wave 2 | 10 / 10 | — |
| `packages/testing/test/usage/check-a-run-store-with-the-contract.test.ts` wave 1 | 11 / 12 | "parties: the parties a record was created with survive every write and the next acquire": divergence D-61 |
| `packages/testing/test/usage/check-a-vector-port-with-the-contract.test.ts` wave 2 | 11 / 11 | — |
| `packages/testing/test/usage/check-an-agent-wrapper-with-the-run-handle-contract.test.ts` wave 2 | 11 / 11 | — |
| `packages/testing/test/usage/check-an-approval-store-with-the-contract.test.ts` wave 2 | 18 / 19 | "answer: keeps the approver and the authorization of the answer, through every read": divergence D-61 |
| `packages/testing/test/usage/draw-repeatable-random-values.test.ts` wave 1 | 3 / 3 | — |
| `packages/testing/test/usage/forbid-network-access-in-tests.test.ts` wave 1 | 6 / 6 | — |
| `packages/testing/test/usage/keep-conversations-per-tenant-in-memory.test.ts` wave 2 | 1 / 1 | — |
| `packages/testing/test/usage/keep-credentials-out-of-cassette-urls.test.ts` wave 2 | 2 / 2 | — |
| `packages/testing/test/usage/list-the-documents-of-a-memory-vector-port.test.ts` wave 2 | 3 / 3 | — |
| `packages/testing/test/usage/pin-the-clock-and-ids.test.ts` wave 1 | 2 / 2 | — |
| `packages/testing/test/usage/record-http-exchanges-without-secrets.test.ts` wave 1 | 5 / 5 | — |
| `packages/testing/test/usage/replay-recorded-http-exchanges.test.ts` wave 1 | 8 / 8 | — |
| `packages/testing/test/usage/script-a-model.test.ts` wave 1 | 5 / 5 | — |
| `packages/testing/test/usage/search-documents-without-an-embedding-model.test.ts` wave 2 | 5 / 5 | — |
| `packages/tools/test/acceptance/agent-tool.test.ts` | 5 / 5 | — |
| `packages/tools/test/acceptance/retrying.test.ts` | 8 / 8 | — |
| `packages/tools/test/acceptance/todo-tool.test.ts` | 1 / 1 | — |
| `packages/tools/test/unit/tool-content.test.ts` | 1 / 1 | — |
| `packages/tools/test/usage/ask-approval-before-a-tool-call.test.ts` | 1 / 1 | — |
| `packages/tools/test/usage/bound-a-tool-call-in-time.test.ts` | 5 / 5 | — |
| `packages/tools/test/usage/bring-your-own-json-schema.test.ts` | 1 / 2 | "FR-TL5: given a Standard Schema validator with no JSON Schema form, when it is passed alone as input, then defineTool throws LugosConfigError and the type checker refuses it too": ts-only: a Standard Schema validator passed alone, with no Standard JSON Schema form, and a compile-time error for it; a Python `ToolInputSchema` takes the JSON Schema and the validator as they are, both required, which pyright checks |
| `packages/tools/test/usage/cap-the-size-of-a-tool-result.test.ts` | 3 / 3 | — |
| `packages/tools/test/usage/declare-a-tool-idempotent.test.ts` | 1 / 1 | — |
| `packages/tools/test/usage/define-a-tool-from-a-schema.test.ts` | 2 / 3 | "FR-TL6: given a tool defined from a typed schema, when its execute is written, then its input has the type the schema infers and a wrong use fails type-checking": ts-only: an input type inferred from a schema library value at compile time; a Python `ToolInputSchema[I]` takes its type from its validator, which pyright checks |
| `packages/tools/test/usage/delegate-a-task-to-a-subagent.test.ts` | 1 / 1 | — |
| `packages/tools/test/usage/fix-a-refused-tool-definition.test.ts` | 4 / 4 | — |
| `packages/tools/test/usage/plan-a-long-run-with-a-todo-list.test.ts` | 1 / 1 | — |
| `packages/tools/test/usage/report-a-tool-failure-to-the-model.test.ts` | 1 / 1 | — |
| `packages/tools/test/usage/retry-an-idempotent-tool.test.ts` | 1 / 1 | — |
| `packages/tools/test/usage/validate-what-a-tool-returns.test.ts` | 3 / 3 | — |

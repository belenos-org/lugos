# Parity map: Python implementation

One row per reference test file of the waves at the spec pin, and one per package outside M15 ([ADR 0018](../../docs/decisions/0018-multi-language-ports.md), section 4). `check-parity` counts the entries the Python implementation tests carry, from each test module's `Ports:` line and each test's title; every entry not ported has one gap, its title as a JSON string, then its reason: `ts-only: <why>`, `divergence D-n` or `pending T-n`.

| Reference file | Ported | Gaps |
|---|---|---|
| `packages/core/test/acceptance/abort-hooks.test.ts` | 2 / 2 | — |
| `packages/core/test/acceptance/answer-channel.test.ts` | 7 / 7 | — |
| `packages/core/test/acceptance/answers-and-tool-errors.test.ts` | 3 / 3 | — |
| `packages/core/test/acceptance/budgets.test.ts` | 8 / 8 | — |
| `packages/core/test/acceptance/cancellation.test.ts` | 4 / 4 | — |
| `packages/core/test/acceptance/configuration.test.ts` | 2 / 2 | — |
| `packages/core/test/acceptance/conversation.test.ts` | 4 / 4 | — |
| `packages/core/test/acceptance/durable-runs.test.ts` | 5 / 5 | — |
| `packages/core/test/acceptance/elicitation.test.ts` | 2 / 2 | — |
| `packages/core/test/acceptance/held-text.test.ts` | 2 / 2 | — |
| `packages/core/test/acceptance/incomplete-replies.test.ts` | 3 / 3 | — |
| `packages/core/test/acceptance/interrupt-resume.test.ts` | 3 / 3 | — |
| `packages/core/test/acceptance/long-run.test.ts` | 1 / 1 | — |
| `packages/core/test/acceptance/middleware.test.ts` | 4 / 4 | — |
| `packages/core/test/acceptance/per-run-model.test.ts` | 1 / 1 | — |
| `packages/core/test/acceptance/prepare-model.test.ts` | 7 / 7 | — |
| `packages/core/test/acceptance/provider-data.test.ts` | 4 / 4 | — |
| `packages/core/test/acceptance/recovery.test.ts` | 9 / 9 | — |
| `packages/core/test/acceptance/returned-ask.test.ts` | 5 / 5 | — |
| `packages/core/test/acceptance/run-handle.test.ts` | 1 / 1 | — |
| `packages/core/test/acceptance/structured-output.test.ts` | 1 / 1 | — |
| `packages/core/test/acceptance/text-run.test.ts` | 1 / 1 | — |
| `packages/core/test/acceptance/tool-loop.test.ts` | 5 / 5 | — |
| `packages/core/test/acceptance/tool-not-offered.test.ts` | 1 / 1 | — |
| `packages/core/test/acceptance/tool-usage.test.ts` | 3 / 3 | — |
| `packages/core/test/acceptance/usage-details.test.ts` | 2 / 2 | — |
| `packages/core/test/unit/prepare-model.test.ts` | 2 / 2 | — |
| `packages/core/test/unit/transition.test.ts` | 1 / 1 | — |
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
| `packages/core/test/usage/return-structured-output.test.ts` | 2 / 4 | "given a schema library value that gives both a validator and its JSON Schema, when it is the output, then its draft-2020-12 JSON Schema is sent and the output is typed from it": ts-only: a schema library value converted through Standard JSON Schema, and an output type inferred from it; a Python `OutputSchema` takes the JSON Schema and the validator as they are<br>"given an output whose JSON Schema is not an object, or a JSON Schema without a validator, when the agent is defined, then it is refused": ts-only: a Standard JSON Schema conversion that gives a non-object, and a compile-time error for a schema without a validator; a Python `OutputSchema` requires both, which pyright checks |
| `packages/core/test/usage/rewrite-a-model-request-before-it-is-sent.test.ts` | 2 / 2 | — |
| `packages/core/test/usage/run-with-the-users-own-model.test.ts` | 1 / 1 | — |
| `packages/core/test/usage/search-documents-through-a-vector-port.test.ts` | 2 / 2 | — |
| `packages/core/test/usage/stream-a-run-to-a-client.test.ts` | 4 / 4 | — |
| `packages/core/test/usage/transcribe-a-voice-message.test.ts` | 1 / 1 | — |
| `packages/evals/test/acceptance/cases-from-runs.test.ts` | 4 / 5 | "FR-EVL5: given a case built from a recorded run, when it replays through runGoldenSet with a model scripted for the same tool calls, then trajectoryMatch same scores 1, and changing one tool name or one argument scores 0": pending T20 |
| `packages/evals/test/acceptance/comparison.test.ts` | 1 / 1 | — |
| `packages/evals/test/acceptance/default-report.test.ts` | 0 / 1 | "FR-EVL0: given existing golden sets with no new option, when runGoldenSet, formatReport and checkThresholds run, then the output is deep-equal to 0.9.0 and carries no new key": pending T20 |
| `packages/evals/test/acceptance/feedback.test.ts` | 1 / 1 | — |
| `packages/evals/test/acceptance/heuristics.test.ts` | 0 / 1 | "FR-EVL22: given exactMatch, includes, jsonMatch with ignored keys, regexMatch and embeddingSimilarity on hashEmbedder, when cases are scored, then the expected scores hold, and a case without expected.output or a zero vector is not scored": pending T20 |
| `packages/evals/test/acceptance/judges.test.ts` | 0 / 5 | "FR-EVL7: given judgeScorer on a model that replies in the schema, with a score then with a label, when a case is scored, then the score is the reply score or the label mapped score with explanation, label and usage, the rubric is the only system text, the judged material is only in the user message and toolChoice is none": pending T20<br>"FR-EVL8: given a judge reply that is not JSON, one outside the schema, a judge run ending on its budget, a model error and a reply with a tool call, when a case is scored, then it is not scored with output_invalid for the first two and judge_failed for the others, never 0, and the report does not reject": pending T20<br>"FR-EVL9: given pairwise replies that agree across both orders, that disagree, and where one order is invalid, when compare runs, then agreement gives the verdict, disagreement a tie and an invalid order not scored, raw holds both verdicts mapped back, and pairwiseScorer scores candidate 1, tie 0.5 and baseline 0": pending T20<br>"FR-EVL10: given label pairs forming the 2x2 table of ADR 0014, then pairs with p_e = 1, then a duplicate id, when agreement runs, then percent agreement and kappa equal 0.7 and 0.4, kappa is null when p_e = 1, and a duplicate id throws": pending T20<br>"given fixture replies, when the JSON Schema sent to the model and the judge validator read them, then both accept exactly the same ones": pending T20 |
| `packages/evals/test/acceptance/online.test.ts` | 0 / 5 | "FR-EVL17: given scoredAgent and the bare agent with the same ids and script, and a scorer that never settles, when a run is consumed, then the events are deep-equal and the stream ends while the scoring is still pending": pending T20<br>"FR-EVL18: given a raw scorer that throws synchronously, a rejecting sink, a throwing sample and a throwing onError, when runs are consumed, then no run fails, no unhandled rejection is observed, onError receives each failure but its own, and flush resolves": pending T20<br>"FR-EVL19: given maxPending 2 and 5 runs whose scorers are blocked, when the runs are consumed, then 3 are dropped and onDrop is called 3 times": pending T20<br>"FR-EVL20: given sample returning false, when runs are consumed, then nothing is scored and the sink is never called": pending T20<br>"FR-EVL21: given runs consumed through result, through an early break, ending in run.error, and a run interrupted then resumed, when scoredAgent scores them, then result and run.error runs are scored, the broken one is not, the interrupted one once when its resume ends, and scorers receive case { id: runId }": pending T20 |
| `packages/evals/test/acceptance/trajectory.test.ts` | 2 / 2 | — |
| `packages/evals/test/acceptance/trials.test.ts` | 0 / 4 | "FR-EVL13: given runGoldenSet with trials 5, when it runs, then each case runs 5 times and the per-case and suite statistics equal the reference values; trials 1 passed explicitly gives a Wilson interval, more trials none, and no option no suite": pending T20<br>"FR-EVL14: given the same golden set with concurrency 4 and 16, runs finishing in reverse order and an id source per case, with runIds, when it runs, then the reports are deep-equal to concurrency 1 and at most concurrency runs or scorings are in flight": pending T20<br>"FR-EVL15: given a raw scorer that throws an Error, then a LugosConfigError, then a run whose iterable throws, when runGoldenSet runs, then the first case is not scored with scorer_failed and the others are scored, and the other two reject after the in-flight runs settle": pending T20<br>"FR-EVL23: given a summary scorer, then one named like a scorer, when runGoldenSet, formatReport and checkThresholds run, then its value is in report.summaries, the Markdown and the threshold check, and a shared name throws LugosConfigError when the run starts": pending T20 |
| `packages/evals/test/usage/check-that-citations-were-retrieved.test.ts` | 4 / 4 | — |
| `packages/evals/test/usage/compare-a-new-version-with-the-last-report.test.ts` | 0 / 1 | "given the reports of two versions, when compareReports pairs their cases, then it gives the mean difference, the cases that improved or regressed, a sign-test p-value and, with a seeded random source, a bootstrap interval": pending T20 |
| `packages/evals/test/usage/compare-two-versions-with-a-pairwise-judge.test.ts` | 0 / 2 | "given a judge that prefers the candidate in both orders, when compare runs, then the verdict is candidate; when the orders disagree, it is a tie": pending T20<br>"given a golden set whose cases hold the current answer, when pairwiseScorer scores the new version, then a win scores 1, a tie 0.5, a loss 0, and a case without a baseline is not scored": pending T20 |
| `packages/evals/test/usage/forbid-sources.test.ts` | 4 / 4 | — |
| `packages/evals/test/usage/gate-ci-on-thresholds.test.ts` | 2 / 2 | — |
| `packages/evals/test/usage/grade-answers-with-a-judge-model.test.ts` | 0 / 3 | "given a judge scorer with a rubric and labels, when the golden set runs, then each case gets the label score, the judge reasoning as explanation and the judge usage": pending T20<br>"given a judge whose reply is not in the schema, when a case is scored, then the case is not scored with code output_invalid, never 0": pending T20<br>"given labels from the judge and from a human reviewer on the same items, when agreement runs, then it gives the observed agreement and Cohen kappa": pending T20 |
| `packages/evals/test/usage/keep-scores-as-feedback-records.test.ts` | 1 / 1 | — |
| `packages/evals/test/usage/measure-a-flaky-agent-over-several-trials.test.ts` | 0 / 1 | "given 4 trials per case run 4 at a time, when runGoldenSet runs, then each case gets its trials and statistics, a flaky case is flagged, and the suite gives pass@k and pass^k": pending T20 |
| `packages/evals/test/usage/read-a-golden-set-from-jsonl.test.ts` | 2 / 2 | — |
| `packages/evals/test/usage/render-a-report-as-markdown.test.ts` | 2 / 2 | — |
| `packages/evals/test/usage/run-a-golden-set-and-read-its-report.test.ts` | 0 / 5 | "given three cases, two of them with an expected answer, when runGoldenSet runs them through the agent, then the report gives each scorer its mean over scored cases only, counts the not-scored case apart and keeps one row per case in case order": pending T20<br>"given recorded events instead of a live agent, when runGoldenSet scores them, then each scorer receives the case, every event and the RunResult folded from them": pending T20<br>"given a scorer that never scores and an empty golden set, when runGoldenSet runs them, then the mean is null rather than 0": pending T20<br>"given an asynchronous run function, when runGoldenSet runs three cases, then each case finishes before the next one starts, so a shared store or a rate-limited model sees one run at a time": pending T20<br>"given two cases with the same id, or two scorers with the same name, when runGoldenSet starts, then it rejects with LugosConfigError before running any case": pending T20 |
| `packages/evals/test/usage/score-abstention.test.ts` | 0 / 2 | "FR-SC1: given cases labelled to abstain or answer, observed runs and a caller abstained accessor, when abstainedCorrectly scores them, then matching cases score 1, others 0 and an unlabelled case is not scored": pending T20<br>"given a retrieval agent whose search tool reports abstain: true when it finds nothing, when abstained reads the run events, then the score follows what the tool found, whatever the wording of the answer": pending T20 |
| `packages/evals/test/usage/score-answers-against-the-expected-output.test.ts` | 0 / 2 | "given cases with an expected text, an expected object and none, when the heuristic scorers run, then each scores what it compares and a case without an expected output is not scored": pending T20<br>"given a summary scorer counting the cases whose answer cites a number, when the golden set runs, then its score is in report.summaries and can gate CI like any scorer": pending T20 |
| `packages/evals/test/usage/score-production-runs-in-the-background.test.ts` | 0 / 1 | "given a scored agent sampling every other run, when the application serves two questions, then the answers are unchanged and the sampled run reaches the sink as feedback": pending T20 |
| `packages/evals/test/usage/score-the-tool-calls-of-a-run.test.ts` | 0 / 2 | "given a run with an extra tool call and extra arguments, when trajectoryMatch scores it with includes and partial arguments, then it scores 1, and a case without an expected trajectory is not scored": pending T20<br>"given a date the model may write in another format, when a tool override compares it with a function, then that rule wins over the global argument mode": pending T20 |
| `packages/evals/test/usage/turn-a-production-run-into-a-regression-case.test.ts` | 1 / 2 | "given a run a reviewer marked as good, when caseFromRun records it and the golden set is saved and replayed, then the replay scores its tool calls against the recorded ones": pending T20 |
| `packages/evals/test/usage/validate-structured-output.test.ts` | 0 / 2 | "FR-SC4: given outputs valid and invalid against a schema, when schemaValid scores them, then a valid output scores 1 and an invalid one 0": pending T20<br>"given a hand-written asynchronous validator with the Standard Schema shape, when schemaValid scores runs with it, then it is used as is; a second schemaValid in the same set is refused unless renamed": pending T20 |
| `packages/evals/test/usage/write-a-scorer-of-your-own.test.ts` | 0 / 3 | "given a token limit stored on each case and an asynchronous judge of the caller's own, when they are defined with defineScorer and score a recorded run, then each returns a score in [0, 1] or a reason why the run is not scored": pending T20<br>"given a scorer that returns a score outside [0, 1], when it scores a run, then it rejects with LugosConfigError, and so does the golden set that uses it": pending T20<br>"given a scorer without a name, or one that returns a bare number, when it is defined or scores, then the empty name throws LugosConfigError, the bare number does not compile, and compiled anyway it rejects with LugosConfigError (lugos-6v5)": pending T20 |
| `packages/hitl/test/acceptance/approval-effect.test.ts` | 1 / 1 | — |
| `packages/hitl/test/acceptance/approvals.test.ts` | 2 / 2 | — |
| `packages/hitl/test/acceptance/ask.test.ts` | 1 / 1 | — |
| `packages/hitl/test/acceptance/durable-config.test.ts` | 1 / 1 | — |
| `packages/hitl/test/acceptance/durable-runs.test.ts` | 7 / 7 | — |
| `packages/hitl/test/acceptance/kill-points.test.ts` | 4 / 4 | — |
| `packages/hitl/test/acceptance/managed-stores.test.ts` | 7 / 8 | "FR-GOV6: given opaqueFieldContract and the memory run and approval stores with JsonValue slots, when the contract runs, then any JSON object or string in the state slot and an array in the ask slot read back deep-equal": divergence D-19 |
| `packages/hitl/test/acceptance/task-status.test.ts` | 3 / 3 | — |
| `packages/hitl/test/usage/answer-an-approval-request.test.ts` | 4 / 4 | — |
| `packages/hitl/test/usage/approve-a-tool-call-later.test.ts` | 5 / 5 | — |
| `packages/hitl/test/usage/ask-the-user-a-question.test.ts` | 5 / 5 | — |
| `packages/hitl/test/usage/check-a-form-and-its-answer.test.ts` | 5 / 5 | — |
| `packages/hitl/test/usage/keep-runs-and-approvals-per-tenant.test.ts` | 25 / 27 | "opaque fields: a run store keeps any JSON in its state slot, through create, write and load": divergence D-19<br>"opaque fields: an approval store keeps any JSON in its state and ask slots, through saveRun, loadRun, claimRun, put, get and answer": divergence D-19 |
| `packages/hitl/test/usage/let-unanswered-requests-expire.test.ts` | 2 / 2 | — |
| `packages/hitl/test/usage/list-a-reviewers-queue.test.ts` | 2 / 2 | — |
| `packages/hitl/test/usage/record-approval-requests.test.ts` | 3 / 3 | — |
| `packages/hitl/test/usage/recover-a-run-after-a-crash.test.ts` | 5 / 5 | — |
| `packages/hitl/test/usage/report-a-run-as-a-task.test.ts` | 3 / 3 | — |
| `packages/hitl/test/usage/survive-a-process-restart.test.ts` | 1 / 1 | — |
| `packages/otel/test/acceptance/carrier.test.ts` | 2 / 2 | — |
| `packages/otel/test/acceptance/conventions.test.ts` | 1 / 1 | — |
| `packages/otel/test/acceptance/disabled.test.ts` | 1 / 1 | — |
| `packages/otel/test/acceptance/evaluation-event.test.ts` | 1 / 1 | — |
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
| `packages/provider-http/test/acceptance/messages.test.ts` | 13 / 13 | — |
| `packages/provider-http/test/acceptance/responses-schema.test.ts` | 1 / 1 | — |
| `packages/provider-http/test/acceptance/responses.test.ts` | 15 / 15 | — |
| `packages/provider-http/test/acceptance/transcription.test.ts` | 1 / 1 | — |
| `packages/provider-http/test/conformance/live-replay.test.ts` | 5 / 5 | — |
| `packages/provider-http/test/conformance/responses-live-replay.test.ts` | 5 / 5 | — |
| `packages/provider-http/test/endpoints/caller-identity.test.ts` | 1 / 1 | — |
| `packages/provider-http/test/endpoints/credentials.test.ts` | 1 / 1 | — |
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
| `packages/provider-http/test/usage/supply-credentials-at-each-request.test.ts` | 8 / 8 | — |
| `packages/provider-http/test/usage/transcribe-audio.test.ts` | 4 / 4 | — |
| `packages/provider-http/test/usage/use-a-provider-prompt-cache.test.ts` | 2 / 2 | — |
| `packages/rag/test/usage/chunk-a-markdown-document.test.ts` | 5 / 5 | — |
| `packages/rag/test/usage/cite-only-retrieved-passages.test.ts` | 6 / 6 | — |
| `packages/rag/test/usage/give-the-model-a-search-tool.test.ts` | 4 / 4 | — |
| `packages/rag/test/usage/index-documents.test.ts` | 6 / 6 | — |
| `packages/rag/test/usage/restrict-retrieval-with-a-mandatory-filter.test.ts` | 3 / 3 | — |
| `packages/rag/test/usage/retrieve-passages.test.ts` | 5 / 5 | — |
| `packages/testing/test/contracts/lifecycle-cases.test.ts` wave 2 | 5 / 6 | "FR-GOV6: given opaqueFieldContract, reference run and approval stores with JsonValue slots, and a run store that rebuilds its state from typed fields, when the contract runs against each, then an envelope object, a string and a JSON array read back deep-equal through create, write, load, saveRun, loadRun, claimRun, put, get and answer, and the rebuilding store fails": divergence D-19 |
| `packages/testing/test/contracts/model-port-cases.test.ts` wave 1 | 9 / 9 | — |
| `packages/testing/test/contracts/prompt-source-cases.test.ts` wave 2 | 1 / 1 | — |
| `packages/testing/test/contracts/run-store-contract.test.ts` wave 1 | 1 / 1 | — |
| `packages/testing/test/contracts/store-cases.test.ts` wave 2 | 5 / 5 | — |
| `packages/testing/test/usage/check-a-conversation-store-with-the-contract.test.ts` wave 1 | 8 / 8 | — |
| `packages/testing/test/usage/check-a-managed-store-with-the-lifecycle-contracts.test.ts` wave 2 | 13 / 13 | — |
| `packages/testing/test/usage/check-a-model-port-with-the-contract.test.ts` wave 1 | 10 / 10 | — |
| `packages/testing/test/usage/check-a-prompt-source-with-the-contract.test.ts` wave 2 | 10 / 10 | — |
| `packages/testing/test/usage/check-a-run-store-with-the-contract.test.ts` wave 1 | 11 / 11 | — |
| `packages/testing/test/usage/check-a-vector-port-with-the-contract.test.ts` wave 2 | 11 / 11 | — |
| `packages/testing/test/usage/check-an-approval-store-with-the-contract.test.ts` wave 2 | 18 / 18 | — |
| `packages/testing/test/usage/draw-repeatable-random-values.test.ts` wave 1 | 3 / 3 | — |
| `packages/testing/test/usage/forbid-network-access-in-tests.test.ts` wave 1 | 6 / 6 | — |
| `packages/testing/test/usage/keep-conversations-per-tenant-in-memory.test.ts` wave 2 | 1 / 1 | — |
| `packages/testing/test/usage/pin-the-clock-and-ids.test.ts` wave 1 | 2 / 2 | — |
| `packages/testing/test/usage/record-http-exchanges-without-secrets.test.ts` wave 1 | 5 / 5 | — |
| `packages/testing/test/usage/replay-recorded-http-exchanges.test.ts` wave 1 | 8 / 8 | — |
| `packages/testing/test/usage/script-a-model.test.ts` wave 1 | 5 / 5 | — |
| `packages/testing/test/usage/search-documents-without-an-embedding-model.test.ts` wave 2 | 5 / 5 | — |
| `packages/tools/test/acceptance/agent-tool.test.ts` | 5 / 5 | — |
| `packages/tools/test/acceptance/retrying.test.ts` | 8 / 8 | — |
| `packages/tools/test/acceptance/todo-tool.test.ts` | 1 / 1 | — |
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
| `packages/a2a` | 0 / 28 | "*": out-of-scope |
| `packages/a2ui` | 0 / 14 | "*": out-of-scope |
| `packages/ag-ui` | 0 / 39 | "*": out-of-scope |
| `packages/context` | 0 / 11 | "*": out-of-scope |
| `packages/elysia` | 0 / 29 | "*": out-of-scope |
| `packages/governance` | 0 / 28 | "*": out-of-scope |
| `packages/mcp` | 0 / 27 | "*": out-of-scope |
| `packages/models` | 0 / 77 | "*": out-of-scope |

# Parity map: Rust implementation

One row per reference test file of the waves at the spec pin, and one per package outside them ([ADR 0018](../../docs/decisions/0018-multi-language-ports.md), section 4): waves 1 and 2 are M15's, wave 3 (`context`, `models`, `governance`) is M18's ([ADR 0021](../../docs/decisions/0021-models-context-governance-ports.md), section 2). `check-parity` counts the entries the Rust implementation tests carry, from each test module's `Ports:` line and each test's title; every entry not ported has one gap, its title as a JSON string, then its reason: `ts-only: <why>`, `divergence D-n` or `pending T-n`.

| Reference file | Ported | Gaps |
|---|---|---|
| `packages/context/test/acceptance/compaction.test.ts` | 0 / 3 | "FR-CTX12: given compaction with a trigger false for 4 steps then true, keepSteps 2, chunkSteps 3, a counting summarize and a Map memo, assistant messages carrying provider data, then two namespaces sharing one memo, when a run of 10 steps is made and then a second run with the same memo and transcript, then the requests are unchanged while the trigger is false or the head is empty, then [system, summary, …tail] with the head cut at floor((S − 2) / 3) × 3 units, no provider data in the tail, the summarizer called only when the head grows, the prefix identical between moves, no summarizer call in the second run, and one summary per namespace": pending T6<br>"FR-CTX13: given 200 transcripts generated with seededRandom(1314), with zero to four tool calls per step, provider data, guide feedback and conversation history, and random keepSteps and chunkSteps, when compaction prepares each with a trigger always true, then every tool call has its result after it and every result follows its call, the summary is a user message right after the system message, no later message holds provider data, and the last assistant message equals the transcript’s without its provider data": pending T6<br>"FR-CTX14: given a summarize that returns usage with an onUsage, the same without onUsage, a memo hit, a summarize that throws, and keepSteps 0, chunkSteps 1.5 or no memo, when each runs or is built, then onUsage receives the usage once with that step's hook context and no usage event or RunResult.usage carries it, the run is unchanged without onUsage, a memo hit calls neither, the throw ends the run with its error, and the invalid options throw LugosConfigError": pending T6 |
| `packages/context/test/acceptance/redaction.test.ts` | 0 / 2 | "FR-CTX16: given redaction(redact) with a redact that replaces a marker and records where, and a transcript holding the marker in the system message, user text, assistant text, a tool call's input (as a string leaf and as an object key), a tool result's output, provider data and a tool description, when the request is prepared, then the model receives the marker replaced in user text, assistant text, the tool call's string leaf (its input still valid JSON) and the tool result; the system message, the object key, provider data and the tool spec are unchanged; state.messages still holds the marker; redactMessages gives the same messages": pending T6<br>"given a tool call whose input is not JSON, when redactMessages walks it, then the input is redacted as one text": pending T6 |
| `packages/context/test/acceptance/tool-selection.test.ts` | 0 / 1 | "FR-CTX15: given toolSelection with a select returning ['c', 'x'] for tools a, b, c, d, always: ['a'] and endOn: 'b', and a model that calls d, then answers through b, when a run is made, then the request's tools are a, b, c in the agent's order, the call to d is refused with tool_not_offered and d never runs, and select receives the hook context and the planned tools": pending T6 |
| `packages/context/test/usage/keep-a-long-run-inside-the-context-window.test.ts` | 0 / 2 | "given compaction with a size trigger, keepSteps 2, chunkSteps 2, your summarizer and a Map memo, when a run of six steps is made, then later model calls send [system, summary, last steps], and the summarizer’s usage reaches onUsage, not the run": pending T6<br>"given keepSteps 0, when compaction is built, then it throws LugosConfigError": pending T6 |
| `packages/context/test/usage/offer-only-the-tools-a-step-needs.test.ts` | 0 / 1 | "given toolSelection whose select offers the search tools while the user asks a question, when the model calls a hidden tool anyway, then the request lists only the selected tools, the hidden call gets tool_not_offered and never runs, and the run goes on": pending T6 |
| `packages/context/test/usage/redact-what-a-model-call-sends.test.ts` | 0 / 2 | "given an agent with redaction(redact) as its last middleware and a user message holding an e-mail address, when the run makes its model calls, then the model receives the address replaced in the user text and in the tool result, and the run result keeps the original answer": pending T6<br>"given a transcript for your own summarizer, when redactMessages walks it, then each text is redacted with where it comes from, and a tool call's input stays valid JSON": pending T6 |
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
| `packages/core/test/acceptance/returned-ask.test.ts` | 4 / 5 | "ends the call tool_failed without an interrupt when its carry or its form is not JSON (Regression: M6 judge finding, c973b5c)": divergence D-10 |
| `packages/core/test/acceptance/run-handle.test.ts` | 1 / 1 | — |
| `packages/core/test/acceptance/structured-output.test.ts` | 1 / 1 | — |
| `packages/core/test/acceptance/text-run.test.ts` | 1 / 1 | — |
| `packages/core/test/acceptance/tool-loop.test.ts` | 5 / 5 | — |
| `packages/core/test/acceptance/tool-not-offered.test.ts` | 1 / 1 | — |
| `packages/core/test/acceptance/tool-usage.test.ts` | 3 / 3 | — |
| `packages/core/test/acceptance/usage-details.test.ts` | 2 / 2 | — |
| `packages/core/test/unit/failed-save-usage.test.ts` | 1 / 1 | — |
| `packages/core/test/unit/interrupt-order.test.ts` | 3 / 3 | — |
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
| `packages/core/test/usage/return-structured-output.test.ts` | 3 / 4 | "given an output whose JSON Schema is not an object, or a JSON Schema without a validator, when the agent is defined, then it is refused": ts-only: an OutputSchema's schema is a JSON object map and its check is required, so neither case compiles |
| `packages/core/test/usage/rewrite-a-model-request-before-it-is-sent.test.ts` | 2 / 2 | — |
| `packages/core/test/usage/run-with-the-users-own-model.test.ts` | 1 / 1 | — |
| `packages/core/test/usage/search-documents-through-a-vector-port.test.ts` | 2 / 2 | — |
| `packages/core/test/usage/stream-a-run-to-a-client.test.ts` | 4 / 4 | — |
| `packages/core/test/usage/transcribe-a-voice-message.test.ts` | 1 / 1 | — |
| `packages/evals/test/acceptance/cases-from-runs.test.ts` | 5 / 5 | — |
| `packages/evals/test/acceptance/comparison.test.ts` | 1 / 1 | — |
| `packages/evals/test/acceptance/default-report.test.ts` | 1 / 1 | — |
| `packages/evals/test/acceptance/feedback.test.ts` | 1 / 1 | — |
| `packages/evals/test/acceptance/heuristics.test.ts` | 1 / 1 | — |
| `packages/evals/test/acceptance/judges.test.ts` | 5 / 5 | — |
| `packages/evals/test/acceptance/online.test.ts` | 5 / 5 | — |
| `packages/evals/test/acceptance/trajectory.test.ts` | 2 / 2 | — |
| `packages/evals/test/acceptance/trials.test.ts` | 4 / 4 | — |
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
| `packages/governance/test/acceptance/audit.test.ts` | 0 / 4 | "FR-GOV13: given an audited agent with a write tool needing approval and a beforeTool hook denying a second tool, resumed twice through an inner agent that records its first pull, and a second agent whose model fails, when they run, then each auditable event gives one entry in event order, a resume's run.started and approval.applied come before the first pull, and the failed run ends with run.ended error and the error's code": pending T8a<br>"FR-GOV14: given an audited durable desk, requests p and q recorded by u0, e past its expiry and an elicitation recorded by u1, when they are answered, refused, resumed and released, then the sink receives approval.requested, approval.answered for every answer refused or not, resume.refused, run.claimed and run.released in call order, and the desk returns what the unwrapped desk returns": pending T8a<br>"FR-GOV15: given sinks that reject on (a) a resume’s approval.applied under a durable desk, (b) a durable run’s hook.decision, (c) run.claimed and (d) approval.answered, and then a sink that resolves after a delay, when each is audited, then (a) the inner run is never pulled and ends audit_failed, (b) the inner run is aborted and drained, (c) and (d) reject with audit_failed, the claim released and the answer kept, and no event is yielded before its entry is accepted": pending T8a<br>"FR-GOV16: given a scripted run and desk session giving every entry type, with canaries in the input, tool inputs, an edited input, an elicitation and its answer, the reasons and the output, when the entries are collected, then each is JSON-safe with strings, numbers and booleans only, none holds a canary by default, and with content entry exactly the reasons appear, in reason": pending T8a |
| `packages/governance/test/acceptance/encrypted.test.ts` | 0 / 4 | "FR-GOV17: given encrypted wrappers over the memory stores with JsonValue slots and an AES-256-GCM key ring, when the store and lifecycle contracts run and a durable agent with an approval and a conversation is killed after its reply save point, recovered, interrupted and resumed through a desk on them, then every case passes and the run ends end with the output it has over plain stores": pending T8b<br>"FR-GOV18: given canaries in every content field of runs, journals, ends, approvals and conversations written through the encrypted stores, when the inner stores are serialized, then no canary appears, every clear field equals its value in plain stores holding the same data, and each sealed slot holds an envelope with a 12-byte IV": pending T8b<br>"FR-GOV19: given two sealed records of each kind, when a ciphertext byte changes, a sealed value moves to another record, tenant, field or store kind, a key id names no key, a clear value stands where a sealed one is expected, and a durable run’s key ring rejects at a save point, then each read rejects store_decrypt_failed, or store_key_unavailable for the unknown key, and the run ends run_store_failed": pending T8b<br>"FR-GOV20: given a key ring moving from k1 to k2 that records its calls and scopes, AES-GCM 128-bit and HMAC current keys, and a decrypt-only key, when records are written under k1, read and rewritten under k2, a value is sealed twice and each wrong key is used, then old records open by id, rewritten fields carry k2, the ring is read at every operation with the call’s scope, two seals differ, each wrong key rejects LugosConfigError and the decrypt-only key opens": pending T8b |
| `packages/governance/test/acceptance/stores.test.ts` | 0 / 6 | "FR-GOV9: given type tests in @lugos/governance, when they compile, then the memory stores are managed stores and core stores, each managed type fits its lifecycle contract, and a view refuses a scope argument and is refused by scoped": pending T8a<br>"FR-GOV10: given scoped views of tenant A with labels subject u1 over a memory store of each kind, and 200 seeded interleavings over views of A, B, C and the unscoped store, when the store contracts run against the views, a durable run with an approval goes through them, and the interleavings run, then every case passes, the run, its approvals and its exchange are in tenant A with the labels, and each tenant matches its own model": pending T8a<br>"FR-GOV11: given views of subjects u1 and u2 in tenant A and of u1 in tenant B, each with a durable run, its approval and an exchange, and stores that record their deletes, when forget runs for u1 in A, then with empty labels, then every record of u1 in A is gone, runs first, the ids are returned per kind, the others are unchanged, and empty labels reject and delete nothing": pending T8a<br>"FR-GOV12: given audited stores of each kind under a view of tenant A, with a recording sink and then a rejecting one, when delete, prune and every other method are called, then the sink receives store.deleted ok then missing and store.pruned with its count and before, nothing else, each method returns what the store returns, and a rejecting sink makes delete reject with audit_failed after the deletion": pending T8a<br>"FR-GOV24: given a durable and a non-durable desk over managed memory stores, each with an interrupted run whose requests are answered, one approved and one expired, when (a) the documented sweep runs, (b) forget runs by the runs' labels, (c) the approval store alone is pruned, then after (a) and (b) resumeOptions answers missing, never unrecorded, and the durable desk's record rejects and writes nothing; after (c) the durable run is intact and ready": pending T8a<br>"FR-GOV29: given the memory stores, the audited and encrypted wrappers and forget, when prune is called with no before, NaN or Infinity, and forget with empty labels, then each rejects with LugosConfigError and deletes nothing": pending T8b |
| `packages/governance/test/acceptance/wrappers.test.ts` | 0 / 7 | "given a hook that guides once and a run resumed with a declined elicitation, a reason and an answer key naming no request, when they are audited with content, then guide keeps its feedback as the reason, the declined request is denied with code decline and its reason, and the extra key gives nothing": pending T8a<br>"given an audited run, when its consumer breaks out early, then the inner run is aborted and every remaining event is still audited; a second iteration throws run_consumed": pending T8a<br>"given an audited run whose consumer reads only result, or reads result after breaking, when it ends, then the result is the inner result and every entry is written": pending T8a<br>"given a sink that throws a string, when a run is audited, then the run ends with run.error audit_failed naming it": pending T8a<br>"given an audited non-durable desk, when a run is recorded, read, queued and released, then get, queue and runAgent pass through unaudited, release gives run.released, and the desk is not durable": pending T8a<br>"given audited managed stores, when every method other than delete and prune is called, then each returns what the store returns and gives no entry": pending T8a<br>"given more than one page of records of a subject in one store and no other store, when forget runs, then it pages through every record and deletes them all": pending T8a |
| `packages/governance/test/usage/audit-who-decided-what.test.ts` | 0 / 1 | "given an audited agent and an audited durable desk, when a run is interrupted, approved and resumed, then the trail names who did each step, holds no content, and a refused entry stops the resume before it runs": pending T8a |
| `packages/governance/test/usage/keep-tenants-apart-and-forget-a-subject.test.ts` | 0 / 1 | "given audited managed stores and a view per tenant and subject, when records are written, swept and forgotten, then each tenant sees only its own records, each deletion gives an entry, and forget removes the subject runs first": pending T8a |
| `packages/governance/test/usage/keep-your-keys-in-a-key-ring.test.ts` | 0 / 1 | "given one AES-GCM 256-bit key per tenant, when the ring is asked for the current key and a key by id, then it answers from the scope and the key id only": pending T8b |
| `packages/governance/test/usage/seal-stored-content-with-your-keys.test.ts` | 0 / 1 | "given a conversation store wrapped with encrypted and a key ring that rotates, when exchanges are appended before and after the rotation, then they read back in clear, the database holds no content, and a value moved to another conversation is refused": pending T8b |
| `packages/governance/test/usage/type-a-store-adapter-as-a-managed-store.test.ts` | 0 / 2 | "given the managed store types, when an adapter is typed with them, then it is assignable to its core port, and its generic slots hold sealed JSON": pending T8a<br>"given a store of five ended records, when the caller sweeps and lists it, then prune is called until a page comes back short and list follows the cursor to the end": pending T8a |
| `packages/governance/test/usage/write-audit-entries-as-json-lines.test.ts` | 0 / 1 | "given a sink that appends JSON lines, when it receives audit entries, then each line parses back to its entry and holds strings, numbers and booleans only": pending T8a |
| `packages/hitl/test/acceptance/approval-effect.test.ts` | 1 / 1 | — |
| `packages/hitl/test/acceptance/approvals.test.ts` | 2 / 2 | — |
| `packages/hitl/test/acceptance/ask.test.ts` | 1 / 1 | — |
| `packages/hitl/test/acceptance/durable-config.test.ts` | 1 / 1 | — |
| `packages/hitl/test/acceptance/durable-runs.test.ts` | 7 / 7 | — |
| `packages/hitl/test/acceptance/kill-points.test.ts` | 4 / 4 | — |
| `packages/hitl/test/acceptance/managed-stores.test.ts` | 6 / 8 | "FR-GOV6: given opaqueFieldContract and the memory run and approval stores with JsonValue slots, when the contract runs, then any JSON object or string in the state slot and an array in the ask slot read back deep-equal": divergence D-16<br>"given managed memory stores whose clock gives negative times or times that String writes in exponent form, when every unit is listed one per page, then each page accepts the cursor the store issued and every unit is listed once": divergence D-10 |
| `packages/hitl/test/acceptance/task-status.test.ts` | 3 / 3 | — |
| `packages/hitl/test/usage/answer-an-approval-request.test.ts` | 4 / 4 | — |
| `packages/hitl/test/usage/approve-a-tool-call-later.test.ts` | 5 / 5 | — |
| `packages/hitl/test/usage/ask-the-user-a-question.test.ts` | 5 / 5 | — |
| `packages/hitl/test/usage/check-a-form-and-its-answer.test.ts` | 5 / 5 | — |
| `packages/hitl/test/usage/keep-runs-and-approvals-per-tenant.test.ts` | 25 / 27 | "opaque fields: a run store keeps any JSON in its state slot, through create, write and load": divergence D-16<br>"opaque fields: an approval store keeps any JSON in its state and ask slots, through saveRun, loadRun, claimRun, put, get and answer": divergence D-16 |
| `packages/hitl/test/usage/let-unanswered-requests-expire.test.ts` | 2 / 2 | — |
| `packages/hitl/test/usage/list-a-reviewers-queue.test.ts` | 2 / 2 | — |
| `packages/hitl/test/usage/record-approval-requests.test.ts` | 3 / 3 | — |
| `packages/hitl/test/usage/recover-a-run-after-a-crash.test.ts` | 5 / 5 | — |
| `packages/hitl/test/usage/report-a-run-as-a-task.test.ts` | 3 / 3 | — |
| `packages/hitl/test/usage/survive-a-process-restart.test.ts` | 1 / 1 | — |
| `packages/models/test/acceptance/cached-model.test.ts` | 13 / 15 | "FR-RES18: given a cache hit with a signal aborted before the model call, when it streams, then it rejects with signal.reason and yields no part": divergence D-3<br>"FR-RES18: given a cache whose set rejects and an onError that throws, when a request streams, then every part is delivered and no rejection is left unhandled": divergence D-34 |
| `packages/models/test/acceptance/cached-prompt-source.test.ts` | 18 / 23 | "FR-RES26: given a cached label whose revalidation rejects and an onError that throws, when it is fetched stale, then the stale entry is returned and no rejection is left unhandled": divergence D-35<br>"FR-RES26: given a fallback and a failing source, when a miss is fetched with an aborted signal, before or during the source call, then it rejects with signal.reason and the fallback is not called": divergence D-3<br>"FR-RES26: given a warm cache, when a prompt is fetched with an aborted signal, then it rejects with signal.reason": divergence D-3<br>"FR-RES26: given the contract, then it has its seven cases": divergence D-3<br>"abort: a fetch with an aborted signal rejects with signal.reason, unwrapped": divergence D-3 |
| `packages/models/test/acceptance/fallback-model.test.ts` | 16 / 20 | "FR-RES13: given row 7, the signal is aborted while a waits, when fallbackModel streams with the default predicate, then it rejects with signal.reason, unwrapped, and never calls b": divergence D-3<br>"FR-RES13: given row 8, a throws signal.reason after an abort and the reason has retryable: true, when fallbackModel streams with the default predicate, then it rejects with signal.reason and never calls b": divergence D-3<br>"FR-RES13: given row 14, a yields a retryable error part first and the signal is aborted inside onFallBack, when fallbackModel streams with the default predicate, then it rejects with signal.reason, unwrapped, and never calls b": divergence D-3<br>"FR-RES13: given a signal aborted before the model call and a that ignores it and yields a retryable error part first, when fallbackModel streams with the default predicate, then it rejects with signal.reason, unwrapped, and never calls b": divergence D-3 |
| `packages/models/test/acceptance/model-port-contract.test.ts` | 1 / 1 | — |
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
| `packages/provider-http/test/acceptance/responses.test.ts` | 14 / 15 | "FR-OR13: given reasoningText that is not a boolean, when the model is built, then LugosConfigError is thrown": divergence D-10 |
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
| `packages/testing/test/contracts/lifecycle-cases.test.ts` wave 2 | 4 / 6 | "FR-GOV6: given opaqueFieldContract, reference run and approval stores with JsonValue slots, and a run store that rebuilds its state from typed fields, when the contract runs against each, then an envelope object, a string and a JSON array read back deep-equal through create, write, load, saveRun, loadRun, claimRun, put, get and answer, and the rebuilding store fails": divergence D-16<br>"given a managed memory conversation store whose clock gives negative times or times that String writes in exponent form, when every conversation is listed one per page, then each page accepts the cursor the store issued and every conversation is listed once": divergence D-10 |
| `packages/testing/test/contracts/listable-vector-port-cases.test.ts` wave 2 | 1 / 1 | — |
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
| `packages/a2a` | 0 / 28 | "*": out-of-scope |
| `packages/a2ui` | 0 / 14 | "*": out-of-scope |
| `packages/ag-ui` | 0 / 41 | "*": out-of-scope |
| `packages/elysia` | 0 / 31 | "*": out-of-scope |
| `packages/mcp` | 0 / 27 | "*": out-of-scope |

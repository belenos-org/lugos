# Parity map: Python implementation

One row per reference test file of the waves at the spec pin, and one per package outside them ([ADR 0018](../../docs/decisions/0018-multi-language-ports.md), section 4): waves 1 and 2 are M15's, wave 3 (`context`, `models`, `governance`) is M18's ([ADR 0021](../../docs/decisions/0021-models-context-governance-ports.md), section 2). `check-parity` counts the entries the Python implementation tests carry, from each test module's `Ports:` line and each test's title; every entry not ported has one gap, its title as a JSON string, then its reason: `ts-only: <why>`, `divergence D-n` or `pending T-n`.

| Reference file | Ported | Gaps |
|---|---|---|
| `packages/context/test/acceptance/compaction.test.ts` | 3 / 3 | — |
| `packages/context/test/acceptance/redaction.test.ts` | 2 / 2 | — |
| `packages/context/test/acceptance/tool-selection.test.ts` | 1 / 1 | — |
| `packages/context/test/usage/keep-a-long-run-inside-the-context-window.test.ts` | 2 / 2 | — |
| `packages/context/test/usage/offer-only-the-tools-a-step-needs.test.ts` | 1 / 1 | — |
| `packages/context/test/usage/redact-what-a-model-call-sends.test.ts` | 2 / 2 | — |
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
| `packages/core/test/unit/failed-save-usage.test.ts` | 1 / 1 | — |
| `packages/core/test/unit/interrupt-order.test.ts` | 3 / 3 | — |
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
| `packages/core/test/usage/return-structured-output.test.ts` | 2 / 4 | "given a schema library value that gives both a validator and its JSON Schema, when it is the output, then its draft-2020-12 JSON Schema is sent and the output is typed from it": ts-only: a schema library value converted through Standard JSON Schema, and an output type inferred from it; a Python `OutputSchema` takes the JSON Schema and the validator as they are<br>"given an output whose JSON Schema is not an object, or a JSON Schema without a validator, when the agent is defined, then it is refused": ts-only: a Standard JSON Schema conversion that gives a non-object, and a compile-time error for a schema without a validator; a Python `OutputSchema` requires both, which pyright checks |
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
| `packages/governance/test/acceptance/audit.test.ts` | 0 / 4 | "FR-GOV13: given an audited agent with a write tool needing approval and a beforeTool hook denying a second tool, resumed twice through an inner agent that records its first pull, and a second agent whose model fails, when they run, then each auditable event gives one entry in event order, a resume's run.started and approval.applied come before the first pull, and the failed run ends with run.ended error and the error's code": pending T5a<br>"FR-GOV14: given an audited durable desk, requests p and q recorded by u0, e past its expiry and an elicitation recorded by u1, when they are answered, refused, resumed and released, then the sink receives approval.requested, approval.answered for every answer refused or not, resume.refused, run.claimed and run.released in call order, and the desk returns what the unwrapped desk returns": pending T5a<br>"FR-GOV15: given sinks that reject on (a) a resume’s approval.applied under a durable desk, (b) a durable run’s hook.decision, (c) run.claimed and (d) approval.answered, and then a sink that resolves after a delay, when each is audited, then (a) the inner run is never pulled and ends audit_failed, (b) the inner run is aborted and drained, (c) and (d) reject with audit_failed, the claim released and the answer kept, and no event is yielded before its entry is accepted": pending T5a<br>"FR-GOV16: given a scripted run and desk session giving every entry type, with canaries in the input, tool inputs, an edited input, an elicitation and its answer, the reasons and the output, when the entries are collected, then each is JSON-safe with strings, numbers and booleans only, none holds a canary by default, and with content entry exactly the reasons appear, in reason": pending T5a |
| `packages/governance/test/acceptance/encrypted.test.ts` | 0 / 4 | "FR-GOV17: given encrypted wrappers over the memory stores with JsonValue slots and an AES-256-GCM key ring, when the store and lifecycle contracts run and a durable agent with an approval and a conversation is killed after its reply save point, recovered, interrupted and resumed through a desk on them, then every case passes and the run ends end with the output it has over plain stores": pending T5b<br>"FR-GOV18: given canaries in every content field of runs, journals, ends, approvals and conversations written through the encrypted stores, when the inner stores are serialized, then no canary appears, every clear field equals its value in plain stores holding the same data, and each sealed slot holds an envelope with a 12-byte IV": pending T5b<br>"FR-GOV19: given two sealed records of each kind, when a ciphertext byte changes, a sealed value moves to another record, tenant, field or store kind, a key id names no key, a clear value stands where a sealed one is expected, and a durable run’s key ring rejects at a save point, then each read rejects store_decrypt_failed, or store_key_unavailable for the unknown key, and the run ends run_store_failed": pending T5b<br>"FR-GOV20: given a key ring moving from k1 to k2 that records its calls and scopes, AES-GCM 128-bit and HMAC current keys, and a decrypt-only key, when records are written under k1, read and rewritten under k2, a value is sealed twice and each wrong key is used, then old records open by id, rewritten fields carry k2, the ring is read at every operation with the call’s scope, two seals differ, each wrong key rejects LugosConfigError and the decrypt-only key opens": pending T5b |
| `packages/governance/test/acceptance/stores.test.ts` | 0 / 6 | "FR-GOV9: given type tests in @lugos/governance, when they compile, then the memory stores are managed stores and core stores, each managed type fits its lifecycle contract, and a view refuses a scope argument and is refused by scoped": pending T5a<br>"FR-GOV10: given scoped views of tenant A with labels subject u1 over a memory store of each kind, and 200 seeded interleavings over views of A, B, C and the unscoped store, when the store contracts run against the views, a durable run with an approval goes through them, and the interleavings run, then every case passes, the run, its approvals and its exchange are in tenant A with the labels, and each tenant matches its own model": pending T5a<br>"FR-GOV11: given views of subjects u1 and u2 in tenant A and of u1 in tenant B, each with a durable run, its approval and an exchange, and stores that record their deletes, when forget runs for u1 in A, then with empty labels, then every record of u1 in A is gone, runs first, the ids are returned per kind, the others are unchanged, and empty labels reject and delete nothing": pending T5a<br>"FR-GOV12: given audited stores of each kind under a view of tenant A, with a recording sink and then a rejecting one, when delete, prune and every other method are called, then the sink receives store.deleted ok then missing and store.pruned with its count and before, nothing else, each method returns what the store returns, and a rejecting sink makes delete reject with audit_failed after the deletion": pending T5a<br>"FR-GOV24: given a durable and a non-durable desk over managed memory stores, each with an interrupted run whose requests are answered, one approved and one expired, when (a) the documented sweep runs, (b) forget runs by the runs' labels, (c) the approval store alone is pruned, then after (a) and (b) resumeOptions answers missing, never unrecorded, and the durable desk's record rejects and writes nothing; after (c) the durable run is intact and ready": pending T5a<br>"FR-GOV29: given the memory stores, the audited and encrypted wrappers and forget, when prune is called with no before, NaN or Infinity, and forget with empty labels, then each rejects with LugosConfigError and deletes nothing": pending T5b |
| `packages/governance/test/acceptance/wrappers.test.ts` | 0 / 7 | "given a hook that guides once and a run resumed with a declined elicitation, a reason and an answer key naming no request, when they are audited with content, then guide keeps its feedback as the reason, the declined request is denied with code decline and its reason, and the extra key gives nothing": pending T5a<br>"given an audited run, when its consumer breaks out early, then the inner run is aborted and every remaining event is still audited; a second iteration throws run_consumed": pending T5a<br>"given an audited run whose consumer reads only result, or reads result after breaking, when it ends, then the result is the inner result and every entry is written": pending T5a<br>"given a sink that throws a string, when a run is audited, then the run ends with run.error audit_failed naming it": pending T5a<br>"given an audited non-durable desk, when a run is recorded, read, queued and released, then get, queue and runAgent pass through unaudited, release gives run.released, and the desk is not durable": pending T5a<br>"given audited managed stores, when every method other than delete and prune is called, then each returns what the store returns and gives no entry": pending T5a<br>"given more than one page of records of a subject in one store and no other store, when forget runs, then it pages through every record and deletes them all": pending T5a |
| `packages/governance/test/usage/audit-who-decided-what.test.ts` | 0 / 1 | "given an audited agent and an audited durable desk, when a run is interrupted, approved and resumed, then the trail names who did each step, holds no content, and a refused entry stops the resume before it runs": pending T5a |
| `packages/governance/test/usage/keep-tenants-apart-and-forget-a-subject.test.ts` | 0 / 1 | "given audited managed stores and a view per tenant and subject, when records are written, swept and forgotten, then each tenant sees only its own records, each deletion gives an entry, and forget removes the subject runs first": pending T5a |
| `packages/governance/test/usage/keep-your-keys-in-a-key-ring.test.ts` | 0 / 1 | "given one AES-GCM 256-bit key per tenant, when the ring is asked for the current key and a key by id, then it answers from the scope and the key id only": pending T5b |
| `packages/governance/test/usage/seal-stored-content-with-your-keys.test.ts` | 0 / 1 | "given a conversation store wrapped with encrypted and a key ring that rotates, when exchanges are appended before and after the rotation, then they read back in clear, the database holds no content, and a value moved to another conversation is refused": pending T5b |
| `packages/governance/test/usage/type-a-store-adapter-as-a-managed-store.test.ts` | 0 / 2 | "given the managed store types, when an adapter is typed with them, then it is assignable to its core port, and its generic slots hold sealed JSON": pending T5a<br>"given a store of five ended records, when the caller sweeps and lists it, then prune is called until a page comes back short and list follows the cursor to the end": pending T5a |
| `packages/governance/test/usage/write-audit-entries-as-json-lines.test.ts` | 0 / 1 | "given a sink that appends JSON lines, when it receives audit entries, then each line parses back to its entry and holds strings, numbers and booleans only": pending T5a |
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
| `packages/models/test/acceptance/cached-model.test.ts` | 0 / 15 | "FR-RES16: given cachedModel over a counting port and a memory cache, when two identical requests stream, then the port is called once, set once with its parts, and the second stream replays them with zero finish usage": pending T4<br>"FR-RES16: given an agent run whose model call is a hit, when the run ends, then its usage event is zero and not estimated": pending T4<br>"FR-RES17: given replies ending with finish length, content-filter, other, an error part, a throw, an abort mid-stream, no finish, finish error, finish interrupted, and a stop reply with non-JSON provider data, when each streams through cachedModel, then set is never called": pending T4<br>"FR-RES17: given a port that breaks the protocol by yielding a part after its finish, when it streams through cachedModel, then every part is yielded and set is never called": pending T4<br>"FR-RES17: given requests that differ only in temperature, in one message or in one tool, when each streams, then each gets its own default key": pending T4<br>"FR-RES17: given the default key, when a request streams, then the key is the SHA-256 hex digest of JSON.stringify([port.id, request without signal])": pending T4<br>"FR-RES17: given a caller key, when a request streams, then the key is used verbatim": pending T4<br>"FR-RES18: given a cache hit with a signal aborted before the model call, when it streams, then it rejects with signal.reason and yields no part": pending T4<br>"FR-RES18: given a cache whose get rejects, when a request streams, then it is a miss: the port streams and onError receives the error": pending T4<br>"FR-RES18: given a cache whose set rejects, when a request streams, then every part is delivered and onError receives the error": pending T4<br>"FR-RES18: given a cache whose set rejects and an onError that throws, when a request streams, then every part is delivered and no rejection is left unhandled": pending T4<br>"FR-RES18: given a cache whose set never settles, when a request streams, then every part, finish included, is yielded and the stream ends": pending T4<br>"FR-RES18: given stored entries with no finish, with two finish parts, with a finish length, with non-JSON provider data, and one that is not an array, when each is read, then each is a miss: the port streams and onError receives one error naming the key": pending T4<br>"FR-RES32: given an agent with budget maxOutputTokens 100 over cachedModel with the default key, when the run is made twice, then the port is called 3 times: the hit charges zero, so the second request carries 100 and misses": pending T4<br>"FR-RES32: given the same agent with a caller key that omits maxOutputTokens, when the run is made twice, then the port is called 2 times: both steps of the second run hit": pending T4 |
| `packages/models/test/acceptance/cached-prompt-source.test.ts` | 0 / 23 | "FR-RES23: given memoryPromptSource and promptSourceContract from @lugos/testing, typed structurally, when they meet PromptSource in a type test, then the shapes are mutually assignable and the contract accepts a PromptSource": pending T4<br>"FR-RES24: given cachedPromptSource over a counting source and a fixedClock, maxAgeMs 60000, when a version is fetched twice, the second time after the clock moved by 10⁹ ms, then the source is called once and both results are deep-equal": pending T4<br>"FR-RES25: given a label the counting source moves from version 1 to 2 after the first fetch, maxAgeMs 60000, when it is fetched at t = 0, 59,999, 60,000 and after the revalidation settles, then 5 concurrent fetches of a new label, then the versions are 1, 1 with no source call, 1 stale with one revalidation started, and 2; a stale fetch during the revalidation starts no second one; the concurrent fetches make one source call": pending T4<br>"FR-RES26: given a bare name, when it is fetched within and past maxAgeMs, then it is cached for maxAgeMs like a label": pending T4<br>"FR-RES26: given a source that rejects with an Error, when a prompt is fetched twice, then each miss rejects with that error and the next fetch calls the source again": pending T4<br>"FR-RES26: given a source that rejects with a LugosError coded prompt_not_found and a fallback, when a missing prompt is fetched, then the rejection is never replaced and the fallback is not called": pending T4<br>"FR-RES26: given a source that fails with an Error on a miss and a fallback, when a prompt is fetched, then the fallback prompt is returned unmodified with its own version, onError receives the failure, and it is not cached": pending T4<br>"FR-RES26: given a cached label whose revalidation rejects, when it is fetched stale, then the stale entry is kept and onError is called once": pending T4<br>"FR-RES26: given a cached label whose revalidation rejects and an onError that throws, when it is fetched stale, then the stale entry is returned and no rejection is left unhandled": pending T4<br>"FR-RES26: given a reference with both version and label, or maxAgeMs -1, when it is fetched or built, then each fails with a LugosConfigError": pending T4<br>"FR-RES26: given two concurrent fetches of one label on a miss, the first's signal aborted while the source call runs, when they settle, then the first rejects with its signal.reason, the second resolves, the source is called once without a signal, and its result is cached": pending T4<br>"FR-RES26: given an abandoned miss, when its source call settles, then its result is cached for the next fetch": pending T4<br>"FR-RES26: given a fallback and a failing source, when a miss is fetched with an aborted signal, before or during the source call, then it rejects with signal.reason and the fallback is not called": pending T4<br>"FR-RES26: given a warm cache, when a prompt is fetched with an aborted signal, then it rejects with signal.reason": pending T4<br>"FR-RES26: given the contract, then it has its seven cases": pending T4<br>"it(name, run)": pending T4<br>"version: a name and a version give that entry, its text unmodified, and no label": pending T4<br>"label: a name and a label give the version the label points to, with label set": pending T4<br>"bare name: a bare name gives a concrete version, whose fetch gives the same text": pending T4<br>"missing: an unknown name, version or label rejects with a LugosError coded prompt_not_found, never another version": pending T4<br>"reference: a version and a label together reject with a LugosError coded config_invalid": pending T4<br>"repeat: two fetches of one version are deep-equal and JSON-safe": pending T4<br>"abort: a fetch with an aborted signal rejects with signal.reason, unwrapped": pending T4 |
| `packages/models/test/acceptance/fallback-model.test.ts` | 0 / 20 | "FR-RES13: given row 1, a throws a retryable error before any part, when fallbackModel streams with the default predicate, then it yields b’s parts, deep-equal to b alone, and calls a once and b once": pending T4<br>"FR-RES13: given row 2, a yields a retryable error part first, when fallbackModel streams with the default predicate, then it yields b’s parts and not a’s error part, and calls a once and b once": pending T4<br>"FR-RES13: given row 3, a yields a permanent error part first (a 401), when fallbackModel streams with the default predicate, then it yields a’s error part and nothing more, and never calls b": pending T4<br>"FR-RES13: given row 4, a throws a plain Error with no retryable, when fallbackModel streams with the default predicate, then it rejects with that error and never calls b": pending T4<br>"FR-RES13: given row 5, a yields a text-delta then a retryable error part, when fallbackModel streams with the default predicate, then it yields both parts as a yielded them and never calls b": pending T4<br>"FR-RES13: given row 6, a yields provider-data then a retryable error part, when fallbackModel streams with the default predicate, then it yields both parts as a yielded them and never calls b": pending T4<br>"FR-RES13: given row 7, the signal is aborted while a waits, when fallbackModel streams with the default predicate, then it rejects with signal.reason, unwrapped, and never calls b": pending T4<br>"FR-RES13: given row 8, a throws signal.reason after an abort and the reason has retryable: true, when fallbackModel streams with the default predicate, then it rejects with signal.reason and never calls b": pending T4<br>"FR-RES13: given row 9, a and then b yield a retryable error part first, when fallbackModel streams with the default predicate, then it yields b’s error part in b’s form and calls a once and b once": pending T4<br>"FR-RES13: given row 10, a yields a retryable error part first and b throws a retryable error, when fallbackModel streams with the default predicate, then it rejects with b’s error and calls a once and b once": pending T4<br>"FR-RES13: given row 11, a yields a permanent error part first, when fallbackModel streams with the predicate () => true, then it yields b’s parts and calls a once and b once": pending T4<br>"FR-RES13: given row 12, a yields a retryable error part first, when fallbackModel streams with the predicate () => false, then it yields a’s error part and never calls b": pending T4<br>"FR-RES13: given row 13, a yields a finish content-filter with no other part, when fallbackModel streams with the predicate () => true, then it yields a’s finish, since a finish is never a reason to fall back, and never calls b": pending T4<br>"FR-RES13: given row 14, a yields a retryable error part first and the signal is aborted inside onFallBack, when fallbackModel streams with the default predicate, then it rejects with signal.reason, unwrapped, and never calls b": pending T4<br>"FR-RES13: given a signal aborted before the model call and a that ignores it and yields a retryable error part first, when fallbackModel streams with the default predicate, then it rejects with signal.reason, unwrapped, and never calls b": pending T4<br>"FR-RES13: given row 15, a completes with zero parts, when fallbackModel streams with the default predicate, then the empty stream passes through unchanged, b is never called, and an agent reports the missing finish": pending T4<br>"FR-RES14: given an empty list, when fallbackModel is built, then it throws LugosConfigError": pending T4<br>"FR-RES14: given two ports a:x and b:y, when fallbackModel is built and an agent runs on it, then its id is a:x and run.started.model is a:x": pending T4<br>"FR-RES14: given three ports and an onFallBack, when the first two fail, then onFallBack receives the error and the failing port once per switch": pending T4<br>"FR-RES14: given two concurrent streams through one fallbackModel whose first port fails only on its first model call, when both stream, then they decide apart: one falls back and one does not": pending T4 |
| `packages/models/test/acceptance/model-port-contract.test.ts` | 0 / 1 | "FR-RES12: given fallbackModel whose first port fails with a retryable error part, routedModel, cachedModel with an empty cache, cachedModel with a cache pre-filled by a first pass, and rateLimited, each around fakeModel([scenario.reply]), when modelPortContract runs, then every case passes for each of the five": pending T4 |
| `packages/models/test/acceptance/rate-limited.test.ts` | 0 / 5 | "FR-RES19: given a model call that ends with a finish, when it streams, then acquire settles before the port is called, record receives the finish usage before the finish is yielded, and release is called once": pending T4<br>"FR-RES19: given model calls that end with an error part, a throw, an abort and an early break, when each streams, then release is called exactly once in each": pending T4<br>"FR-RES19: given an inner port that never settles, consumed by an agent run whose signal is aborted, when it aborts, then release is called once on the abort event, before the inner port settles, and the run ends aborted": pending T4<br>"FR-RES19: given a release that throws and an inner port still waiting, when the signal aborts, then release is called once, the abort raises nothing and no exception is left uncaught": pending T4<br>"FR-RES19: given an acquire that rejects with signal.reason, when the model call streams, then the stream rejects with it and the port is never called": pending T4 |
| `packages/models/test/acceptance/routed-model.test.ts` | 0 / 2 | "FR-RES15: given routedModel(choose, { id: router:default }) with a choose that picks by request.tools.length, when two model calls stream, then choose receives each request, signal included, the chosen port’s parts are yielded unchanged, and id is router:default": pending T4<br>"FR-RES15: given a choose that throws, when a model call streams, then the stream rejects with its error and no port is called": pending T4 |
| `packages/models/test/usage/fall-back-to-another-model.test.ts` | 0 / 3 | "given a primary model that answers overloaded before its first part, when an agent runs on fallbackModel([primary, backup]), then the backup answers, onFallBack names the primary, and the run still reports the primary id": pending T4<br>"given a permanent failure (retryable: false, such as invalid credentials), when the agent runs, then it does not fall back by default and the run ends with the error; a shouldFallBack of your own can choose otherwise": pending T4<br>"given no port, when fallbackModel is built, then it throws LugosConfigError; its options are typed": pending T4 |
| `packages/models/test/usage/read-a-prompt-through-a-cache.test.ts` | 0 / 2 | "given cachedPromptSource over your registry, when the agent is built twice from a label and the registry then goes down, then the registry is read once, the version is known, and the stale prompt keeps serving": pending T4<br>"given a bundled fallback, when the registry is down on the first read, then the bundled prompt answers with its own version, and a missing prompt still rejects with prompt_not_found": pending T4 |
| `packages/models/test/usage/replay-a-cached-reply.test.ts` | 0 / 2 | "given cachedModel over a model and a store of your own, when the same question is asked twice, then the model is called once and the second run replays the reply at zero usage": pending T4<br>"given a store that is down and a key scoped by tenant, when a question is asked, then the model still answers and onError receives the store failure": pending T4 |
| `packages/models/test/usage/route-each-model-call-to-a-model-you-choose.test.ts` | 0 / 2 | "given a choose that picks a model by the size of the request, when two runs ask a short and a long question, then each model call goes to the chosen model and the run reports the router id": pending T4<br>"given a choose that throws because no model fits, when the agent runs, then no model is called and the run ends with that error": pending T4 |
| `packages/models/test/usage/wait-for-your-rate-limiter.test.ts` | 0 / 2 | "given rateLimited over a model and a limiter of one model call at a time, when two runs start together, then both answer, one after the other, and the limiter sees each usage": pending T4<br>"given a limiter with no free slot, when the run is stopped while it waits, then the limiter rejects with the signal reason, the model is never called and the run ends aborted": pending T4 |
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
| `packages/rag/test/usage/check-a-listable-vector-store-with-the-contract.test.ts` | 1 / 1 | — |
| `packages/rag/test/usage/chunk-a-markdown-document.test.ts` | 5 / 5 | — |
| `packages/rag/test/usage/cite-only-retrieved-passages.test.ts` | 6 / 6 | — |
| `packages/rag/test/usage/give-the-model-a-search-tool.test.ts` | 4 / 4 | — |
| `packages/rag/test/usage/index-documents.test.ts` | 6 / 6 | — |
| `packages/rag/test/usage/restrict-retrieval-with-a-mandatory-filter.test.ts` | 3 / 3 | — |
| `packages/rag/test/usage/retrieve-passages.test.ts` | 5 / 5 | — |
| `packages/testing/test/contracts/lifecycle-cases.test.ts` wave 2 | 5 / 6 | "FR-GOV6: given opaqueFieldContract, reference run and approval stores with JsonValue slots, and a run store that rebuilds its state from typed fields, when the contract runs against each, then an envelope object, a string and a JSON array read back deep-equal through create, write, load, saveRun, loadRun, claimRun, put, get and answer, and the rebuilding store fails": divergence D-19 |
| `packages/testing/test/contracts/listable-vector-port-cases.test.ts` wave 2 | 1 / 1 | — |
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
| `packages/testing/test/usage/list-the-documents-of-a-memory-vector-port.test.ts` wave 2 | 3 / 3 | — |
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
| `packages/ag-ui` | 0 / 41 | "*": out-of-scope |
| `packages/elysia` | 0 / 31 | "*": out-of-scope |
| `packages/mcp` | 0 / 27 | "*": out-of-scope |

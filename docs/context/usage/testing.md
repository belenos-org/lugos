# Usage registry: `@lugos/testing` (M10, D-1)

Writer: T3, task lugos-aj9.3. Baseline report: [testing.baseline.json](testing.baseline.json) (T2, on the suite before this change). Final report: [testing.writer.json](testing.writer.json). Catalogue: [scripts/faults/testing.json](../../../scripts/faults/testing.json), unchanged.

## Summary

| | Before | After |
|---|---|---|
| Test files | 15 (9 `acceptance/`, 6 `unit/`) | 16 (13 `usage/`, 3 `contracts/`) |
| Tests (`bun test packages/testing/test`) | 105 | 139 after T4 (132 after T3); 90 in `usage/` (54 of them contract cases registered one by one, `for (const { name, run } of …) it(name, run)`), 49 in `contracts/` |
| Tests importing `src/` | 15 files | 0 |
| Faults caught / 53 | 44 (9 survived) | 53 (0 survived) |
| Exports used / excluded / missing | — | 28 / 0 / 0 (`.` 17, `./deny-network` 3, `./contracts` 8) |
| Challenger faults caught / 12 (T4) | — | 11 on Bun; the 12th is caught on Node (see below) |
| Node coverage of `packages/testing/src` from `usage/` alone | — | 98.54 % lines, 87.77 % branches |

FR-USE4: every fault caught in the baseline is caught in the final report; no baseline-caught fault survives. The 9 baseline survivors are now caught by usage tests (below). `check-criteria` is green: every criterion ID the old tests carried is carried by a test of the same name.

## User tasks → exports → guide → usage test

All files are in [`packages/testing/test/usage/`](../../../typescript/packages/testing/test/usage/). Guide: [docs/guides/testing.md](../../guides/testing.md).

| User task | Exports | Guide section | Usage test |
|---|---|---|---|
| Script the model of an agent, check what each model call was sent | `fakeModel`, `FakeModel`, `Turn` | A complete program; The steps 2; Failure cases | `script-a-model.test.ts` (FR-K1) |
| Make a run repeatable: pin time and ids | `fixedClock`, `sequentialIds` | The steps 3 | `pin-the-clock-and-ids.test.ts` |
| Draw repeatable random values | `seededRandom`, `SeededRandom` | — | `draw-repeatable-random-values.test.ts` |
| Test retrieval without an embedding model or a database | `hashEmbedder`, `memoryVectorPort` | — | `search-documents-without-an-embedding-model.test.ts` |
| Keep a conversation in memory for a test | `memoryConversationStore` | — | `check-a-conversation-store-with-the-contract.test.ts` (FR-IK7 shows the store directly; `keep-a-conversation-in-memory.test.ts` removed in T5, the agent side is @lugos/core's `continue-a-conversation.test.ts`) |
| Make a suite fail when a test reaches the network | `denyNetwork`, `NetworkDenial`, `NetworkAttempt` (`./deny-network`) | The steps 1; Failure cases | `forbid-network-access-in-tests.test.ts` (FR-K2) |
| Test HTTP code offline from cassettes | `recordReplay`, `Cassette`, `Fetch`, `RecordReplayOptions` | HTTP through cassettes; Failure cases | `replay-recorded-http-exchanges.test.ts` (FR-K3) |
| Record cassettes without secrets; scan for keys | `recordReplay`, `findKeyLike`, `Cassette`, `CassetteBody`, `CassetteFormField`, `Fetch` | HTTP through cassettes | `record-http-exchanges-without-secrets.test.ts` (FR-K4, FR-AU6) |
| Check a model adapter or a hand-written `ModelPort` | `modelPortContract`, `modelPortScenarios`, `ModelPortScenario`, `ContractCase` (`./contracts`) | The steps 5 | `check-a-model-port-with-the-contract.test.ts` (FR-EP3, FR-A4) |
| Check a vector store adapter | `vectorPortContract`, `ContractCase` | The steps 5 | `check-a-vector-port-with-the-contract.test.ts` (FR-R6) |
| Check a conversation store | `conversationStoreContract` | The steps 5; Failure cases | `check-a-conversation-store-with-the-contract.test.ts` (FR-CV5, FR-IK7) |
| Check an approval store | `approvalStoreContract` | The steps 5 | `check-an-approval-store-with-the-contract.test.ts` |
| Check a durable run store | `runStoreContract` | The steps 5 | `check-a-run-store-with-the-contract.test.ts` |
| Check a prompt source; read prompts in memory in a test | `promptSourceContract`, `memoryPromptSource`, `PromptEntry`, `PromptSourceShape` (both entry points) | — | `check-a-prompt-source-with-the-contract.test.ts` (M12 T8) |
| Check a managed store: deletion, pruning, listing and tenant isolation; keep any JSON in state slots (added in M14 T3) | `runStoreLifecycleContract`, `approvalStoreLifecycleContract`, `conversationStoreLifecycleContract`, `opaqueFieldContract`, the managed shapes (`./contracts`, the conversation ones also `.`) | Check a managed store with the lifecycle contracts | `check-a-managed-store-with-the-lifecycle-contracts.test.ts` (M14 T3) |
| Keep conversations per tenant in memory for a test (added in M14 T3) | `memoryConversationStore` (with `{ clock }`), `ManagedConversationStoreShape` | Check a managed store with the lifecycle contracts | `keep-conversations-per-tenant-in-memory.test.ts` (M14 T3) |

**Exclusions.** [`exclusions.json`](../../../typescript/packages/testing/test/usage/exclusions.json) is empty: every export of the three entry points is used by a usage test.

## Pre-existing tests and their decisions

Fault ids are those of the catalogue; "now caught by" names the final tests that fail under the fault (see `testing.writer.json`).

| Old file | Cases | Decision | Reason | Faults it caught in the baseline | Now caught by |
|---|---|---|---|---|---|
| `acceptance/fake-model.test.ts` | FR-K1; provider-data turn | merged into `usage/script-a-model.test.ts` (FR-K1 name kept) | same task as the usage page; imported `src/` | fakemodel-cycles-past-the-script, fakemodel-skips-the-first-turn, fixedclock-advances-before-the-first-reading, sequentialids-start-at-zero | `script-a-model` (all four); `pin-the-clock-and-ids` |
| `unit/fake-model.test.ts` | id, recorded requests, past the script, abort before / during; fixedClock ×2; sequentialIds ×2 | merged into `usage/script-a-model.test.ts` and `usage/pin-the-clock-and-ids.test.ts` | each case is a behaviour a user meets; imported `src/` | fakemodel-skips-the-first-turn, fakemodel-ignores-an-aborted-signal, fakemodel-wraps-the-abort-reason, fixedclock-advances-before-the-first-reading, fixedclock-default-step-is-one, sequentialids-start-at-zero, sequentialids-default-prefix-lacks-dash | `script-a-model` (abort test), `pin-the-clock-and-ids` |
| `acceptance/deny-network.test.ts` | FR-K2 | rewritten as `usage/forbid-network-access-in-tests.test.ts` (FR-K2 name kept) | usage format, entry point | denynetwork-records-no-attempt, denynetwork-websocket-unrecorded, denynetwork-restore-drops-fetch | `forbid-network-access-in-tests` |
| `unit/deny-network.test.ts` | Request/URL targets; stacking | merged into `usage/forbid-network-access-in-tests.test.ts` | same task | denynetwork-records-no-attempt, denynetwork-request-target-is-object, denynetwork-restore-drops-fetch | `forbid-network-access-in-tests` |
| `acceptance/record-replay.test.ts` | FR-K3, FR-K4, FR-AU6, multipart match, multipart record | split into `usage/replay-recorded-http-exchanges.test.ts` (FR-K3, multipart match) and `usage/record-http-exchanges-without-secrets.test.ts` (FR-K4, FR-AU6, multipart record) | one user task per file; names kept | replay-json-key-order-matters, replay-answers-404-instead-of-rejecting, replay-ignores-the-body, record-keeps-a-non-key-authorization-header, record-keeps-a-key-in-the-request-body, record-ignores-the-fetch-option, multipart-digest-written-ungrouped, findkeylike-misses-uuid-keys | the two usage files |
| `unit/record-replay.test.ts` | findKeyLike ×6; identical requests in order; method and body; malformed multipart cassette; malformed multipart as text; missing folder; abort ×2 | merged into the two record/replay usage files | same tasks; the abort, missing-folder and malformed-cassette cases are the errors a user meets | findkeylike-misses-short-sk-keys, findkeylike-misses-uuid-keys, replay-serves-a-cassette-twice, replay-answers-404-instead-of-rejecting, record-ignores-the-fetch-option | the two usage files |
| `unit/vectors.test.ts` | seededRandom ×3; hashEmbedder ×5 (incl. the cross-runtime arithmetic regression); memoryVectorPort ×3 | merged into `usage/draw-repeatable-random-values.test.ts` and `usage/search-documents-without-an-embedding-model.test.ts` | same tasks; the plain-arithmetic regression test (Bun and Node gave different last digits with `Math.hypot`) is kept whole as its own usage test (G-2) | seededrandom-int-excludes-max, seededrandom-small-seeds-collide, hashembedder-case-sensitive, hashembedder-not-normalised, hashembedder-ignores-request-dimensions, hashembedder-accepts-zero-dimensions, memoryvector-returns-one-hit-for-topk-zero | the two usage files |
| `acceptance/model-port-contract.test.ts` | FR-A4 | rewritten into `usage/check-a-model-port-with-the-contract.test.ts` (FR-A4 name kept) | the adapter author's task | fakemodel-skips-the-first-turn, fakemodel-ignores-an-aborted-signal, fakemodel-wraps-the-abort-reason, modelcontract-accepts-a-part-after-finish | `check-a-model-port-with-the-contract` |
| `acceptance/hand-written-port.test.ts` | FR-EP3 | merged into `usage/check-a-model-port-with-the-contract.test.ts` (FR-EP3 name kept) | same task | — | — |
| `acceptance/vector-port-contract.test.ts` | FR-R6 | rewritten into `usage/check-a-vector-port-with-the-contract.test.ts` (FR-R6 name kept) | the adapter author's task | memoryvector-applies-only-the-first-clause, memoryvector-sorts-ascending, memoryvector-replace-appends, memoryvector-delete-keeps-fingerprint | `check-a-vector-port-with-the-contract` |
| `acceptance/conversation-store-contract.test.ts` | FR-CV5, FR-IK7 | rewritten into `usage/check-a-conversation-store-with-the-contract.test.ts` (names kept) | the store author's task | memoryconversation-loads-the-first-exchanges, memoryconversation-shares-ids, memoryconversation-duplicate-checks-only-the-last, conversationcontract-ignores-last, conversationcontract-accepts-a-duplicate-runid | `check-a-conversation-store-with-the-contract`, `keep-a-conversation-in-memory` |
| `acceptance/approval-store-contract.test.ts` | contract halves of FR-H7, FR-H8, FR-ASK4, FR-DU3 (no ID in the names) | rewritten into `usage/check-an-approval-store-with-the-contract.test.ts`, the fixture store inlined as "an application's store" | the store author's task; all four planted-store checks kept | — | — |
| `unit/contracts.test.ts` | the modelPortContract cases against ports that break each rule | **kept** as `contracts/model-port-cases.test.ts`, imports switched to `@lugos/testing/contracts`; its two `modelPortScenarios` cases deleted (merged into the usage scenarios test) | G-2: guards that each contract case catches its violation, and only it; alone catches modelcontract-accepts-a-wrapped-abort and modelcontract-accepts-an-id-without-colon | modelcontract-accepts-a-wrapped-abort, modelcontract-accepts-an-id-without-colon, modelcontract-scenario-loses-provider-data (deleted scenario case), fakemodel-* | itself; scenario-loses-provider-data now by `check-a-model-port-with-the-contract` |
| `unit/store-contracts.test.ts` | the store contract cases against stores that break each rule | **kept** as `contracts/store-cases.test.ts`, imports switched to entry points; "passes against memoryConversationStore" and "passes every case against the reference store" deleted (the usage registration and FR-RS1 run the same) | G-2: guards that each case catches its violation; alone catches approvalcontract-accepts-unordered-pending | approvalcontract-accepts-unordered-pending, conversationcontract-ignores-last, runcontract-writes-sequentially, memoryconversation-* (deleted case) | itself; memoryconversation-* now by the conversation usage files |
| `acceptance/run-store-contract.test.ts` | FR-RS1 | **kept** as `contracts/run-store-contract.test.ts`, import switched to `@lugos/testing/contracts` | carries FR-RS1, whose eleven planted stores are too long for a usage page | runcontract-writes-sequentially | itself and `contracts/store-cases` |
| `support/memory-approval-store.ts`, `support/run-stores.ts` | — | moved to `contracts/support/` | used only by the kept contract tests | — | — |

No test imports `src/` any more: the three kept files reach the package through its entry points like the usage tests, but are not usage tests (they use helpers in `contracts/support/` and test the suites rather than show a task).

## Baseline survivors

| Fault | Disposition | Caught now by |
|---|---|---|
| replay-ignores-the-method | caught: a recorded GET does not serve a POST with the same empty body | `replay-recorded-http-exchanges` (recorded GET test) |
| record-redactheaders-is-case-sensitive | caught: `redactHeaders: ['X-Tenant-Secret']` in mixed case | `record-http-exchanges-without-secrets` (FR-AU6) |
| denynetwork-restore-not-idempotent | caught: a late second `restore()` of an inner denial must not reinstall its stand-ins | `forbid-network-access-in-tests` (stacked denials) |
| seededrandom-pick-always-first | caught: 200 picks reach every element | `draw-repeatable-random-values` |
| modelcontract-accepts-an-object-input | caught: an adapter that `JSON.parse`s the tool-call input fails only the tool-call case | `check-a-model-port-with-the-contract` |
| vectorcontract-accepts-a-partial-replace | caught: a port that upserts before it prunes is seen mixed during `replaceDocument` | `check-a-vector-port-with-the-contract` |
| vectorcontract-ignores-topk | caught: a port that ignores `topK` fails the query case | `check-a-vector-port-with-the-contract` |
| approvalcontract-accepts-a-second-claim | caught: a store that lets a claimed version be claimed again fails the second-claim case | `check-an-approval-store-with-the-contract` |
| runcontract-accepts-strict-expiry | caught: a store that treats `expiresAt == now` as live fails the acquire case | `check-a-run-store-with-the-contract` |

No catalogue entry looks wrong; no equivalent mutant.

## T4 answer (challenge in [testing.challenge.md](testing.challenge.md))

Changes, all in usage tests: the `modelPortScenarios` check again asserts that the tool-call request offers `get_weather` (C1, so that merge is now complete); recording redacts cookie, `set-cookie`, `x-auth-token`, a key in the URL and a key in a multipart text field (C2); replay keeps a 429's status and headers and matches the query string (C3); a recorded 204 and a compressed response replay (C4); `restore()` removes an `EventSource` that did not exist before (C5); an agent run with a too-short script or a turn without `finish` ends with `run.error` (`model_incomplete`), and the suite-wide denial pattern is shown as a `describe` (C6); the cassette file name `001-post-v1-chat.json` is asserted (C7); a stale path and two glossary words are fixed (C8, C9).

Challenger faults, report [testing.challenger-faults.json](testing.challenger-faults.json): 11 of 12 caught by the Bun runner. `ch-replay-serves-empty-body-as-text` survives on Bun only: Bun accepts `new Response('', { status: 204 })`, so the planted code behaves the same there. Node rejects that constructor, and with the fault planted by hand, Vitest on Node 22 fails the 204 usage test ("given a recorded 204 and a response the service sent compressed…"). The catalogue's 53 faults are still all caught (`testing.writer.json`, rerun after T4).

The three `contracts/` files are not coverage carriers: they reach the package through its entry points and alone catch modelcontract-accepts-a-wrapped-abort, modelcontract-accepts-an-id-without-colon, approvalcontract-accepts-unordered-pending and (with FR-RS1) the eleven planted run stores, so they stay under G-2.

## T5 minimality (FR-USE5, lugos-aj9.5)

The minimality report flagged four tests with no fault alone, no export alone and no recorded reason. Decisions:

| Flagged test | Decision |
|---|---|
| `keep-a-conversation-in-memory` › given an agent and a memoryConversationStore, when two runs share a conversation id… | deleted: every fault it caught is caught by the conversation contract usage tests; the agent side of a conversation is @lugos/core's `continue-a-conversation` usage test (FR-CV1 there) |
| `keep-a-conversation-in-memory` › given a memoryConversationStore, when exchanges are appended and loaded… | merged into FR-IK7 in `check-a-conversation-store-with-the-contract` (last `last`, JSON output, isolated ids, unknown id, a retried runId behind a later one); file removed |
| `pin-the-clock-and-ids` › given an agent with fixedClock and sequentialIds, when the same test runs twice… | merged with the sequentialIds test of the same file (its assertions kept whole); the merged test alone catches sequentialids-default-prefix-lacks-dash |
| `search-documents-without-an-embedding-model` › plain-arithmetic cosine | regression-named: `Regression: 2cffbef (Math.hypot gave other last digits on Bun and Node)` |

Counts: 139 tests in 16 files before T5, 136 in 15 after. Catalogue on main (65 faults, challengers' included): 64 caught before and after ([testing.final.json](testing.final.json)); the one survivor, ch-replay-serves-empty-body-as-text, is Bun-equivalent and caught on Node (T4 answer). `bun scripts/minimality.ts docs/context/usage/testing.final.json`: no `**none**` row for testing.

## Defects found in `src/`

None.

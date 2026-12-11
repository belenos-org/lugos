# M15 — the Python fault catalogues (FR-LANG39)

Each catalogue `scripts/faults/python/<name>.json` translates the reference catalogue `scripts/faults/<name>.json` (M10): every reference fault that the reference tests catch has a planted Python fault that names it, or a reason why Python has no counterpart. `scripts/ci-local.sh faults python <name>` plants each fault alone in a copy of the package source, runs the package's `unittest` suite on 3.11 against it, and never edits the tree. This report is written by `bun scripts/faults-python.ts --summary` from the JSON reports next to it.

| Package | Planted | Caught | Survived | Reference faults with a reason |
|---|---|---|---|---|
| `lugos-core` | 112 | 112 | 0 | 5 |
| `lugos-testing` | 48 | 48 | 0 | 16 |
| `lugos-provider-http` | 75 | 75 | 0 | 0 |
| `lugos-tools` | 43 | 43 | 0 | 3 |

## `lugos-core`

Every planted fault is caught (112).

| Reference fault | Why it has no Python counterpart |
|---|---|
| `filter-any-clause-suffices` | Not in Python wave 1: matches_filter and the vector port (packages/core/src/domain/filter.ts, ports/vector.ts) come with the rag package in wave 2 (ADR 0018 section 1; the vector-port usage file is 'pending T20' in conformance/parity/python.md), so python/core has no filter code. |
| `filter-missing-key-matches-null` | Not in Python wave 1: matches_filter and the vector port (packages/core/src/domain/filter.ts, ports/vector.ts) come with the rag package in wave 2 (ADR 0018 section 1; the vector-port usage file is 'pending T20' in conformance/parity/python.md), so python/core has no filter code. |
| `filter-matches-inherited-key` | Not in Python wave 1: matches_filter and the vector port (packages/core/src/domain/filter.ts, ports/vector.ts) come with the rag package in wave 2 (ADR 0018 section 1; the vector-port usage file is 'pending T20' in conformance/parity/python.md), so python/core has no filter code. |
| `ch-filter-loose-equality` | Not in Python wave 1: matches_filter and the vector port (packages/core/src/domain/filter.ts, ports/vector.ts) come with the rag package in wave 2 (ADR 0018 section 1; the vector-port usage file is 'pending T20' in conformance/parity/python.md), so python/core has no filter code. |
| `request-bytes-counts-signal` | TypeScript-only construct: the reference's ModelRequest carries the AbortSignal as a field that requestByteLength must skip; Python's ModelRequest has no signal field (ModelPort.stream takes the signal as a separate argument), so request_byte_length has nothing to exclude. |

## `lugos-testing`

Every planted fault is caught (48).

| Reference fault | Why it has no Python counterpart |
|---|---|
| `hashembedder-case-sensitive` | No Python counterpart: hash_embedder (hashEmbedder) lives in the reference's packages/testing/src/vectors.ts, which is not in the Python wave-1 subset of testing (ADR 0018, section 9); it comes with wave 2. |
| `hashembedder-not-normalised` | No Python counterpart: hash_embedder (hashEmbedder) lives in the reference's packages/testing/src/vectors.ts, which is not in the Python wave-1 subset of testing (ADR 0018, section 9); it comes with wave 2. |
| `hashembedder-ignores-request-dimensions` | No Python counterpart: hash_embedder (hashEmbedder) lives in the reference's packages/testing/src/vectors.ts, which is not in the Python wave-1 subset of testing (ADR 0018, section 9); it comes with wave 2. |
| `hashembedder-accepts-zero-dimensions` | No Python counterpart: hash_embedder (hashEmbedder) lives in the reference's packages/testing/src/vectors.ts, which is not in the Python wave-1 subset of testing (ADR 0018, section 9); it comes with wave 2. |
| `memoryvector-applies-only-the-first-clause` | No Python counterpart: memoryVectorPort lives in the reference's packages/testing/src/vectors.ts, which is not in the Python wave-1 subset of testing (ADR 0018, section 9); it comes with wave 2. |
| `memoryvector-returns-one-hit-for-topk-zero` | No Python counterpart: memoryVectorPort lives in the reference's packages/testing/src/vectors.ts, which is not in the Python wave-1 subset of testing (ADR 0018, section 9); it comes with wave 2. |
| `memoryvector-sorts-ascending` | No Python counterpart: memoryVectorPort lives in the reference's packages/testing/src/vectors.ts, which is not in the Python wave-1 subset of testing (ADR 0018, section 9); it comes with wave 2. |
| `memoryvector-replace-appends` | No Python counterpart: memoryVectorPort lives in the reference's packages/testing/src/vectors.ts, which is not in the Python wave-1 subset of testing (ADR 0018, section 9); it comes with wave 2. |
| `memoryvector-delete-keeps-fingerprint` | No Python counterpart: memoryVectorPort lives in the reference's packages/testing/src/vectors.ts, which is not in the Python wave-1 subset of testing (ADR 0018, section 9); it comes with wave 2. |
| `memoryconversation-loads-the-first-exchanges` | No Python counterpart: memoryConversationStore lives in the reference's packages/testing/src/conversations.ts, which is not in the Python wave-1 subset of testing (ADR 0018, section 9); it comes with wave 2. The wave-1 test stores that pass the conversation-store contract are test support (python/testing/tests/support), not lugos.testing. |
| `memoryconversation-shares-ids` | No Python counterpart: memoryConversationStore lives in the reference's packages/testing/src/conversations.ts, which is not in the Python wave-1 subset of testing (ADR 0018, section 9); it comes with wave 2. The wave-1 test stores that pass the conversation-store contract are test support (python/testing/tests/support), not lugos.testing. |
| `memoryconversation-duplicate-checks-only-the-last` | No Python counterpart: memoryConversationStore lives in the reference's packages/testing/src/conversations.ts, which is not in the Python wave-1 subset of testing (ADR 0018, section 9); it comes with wave 2. The wave-1 test stores that pass the conversation-store contract are test support (python/testing/tests/support), not lugos.testing. |
| `vectorcontract-accepts-a-partial-replace` | No Python counterpart: the vector port (vectorPortContract) contract lives in the reference's packages/testing/src/store-contracts.ts outside the lines ADR 0018 section 9 puts in the Python wave-1 subset of testing (which keeps only the run-store and conversation-store contracts); it comes with wave 2. |
| `vectorcontract-ignores-topk` | No Python counterpart: the vector port (vectorPortContract) contract lives in the reference's packages/testing/src/store-contracts.ts outside the lines ADR 0018 section 9 puts in the Python wave-1 subset of testing (which keeps only the run-store and conversation-store contracts); it comes with wave 2. |
| `approvalcontract-accepts-unordered-pending` | No Python counterpart: the approval store (approvalStoreContract) contract lives in the reference's packages/testing/src/store-contracts.ts outside the lines ADR 0018 section 9 puts in the Python wave-1 subset of testing (which keeps only the run-store and conversation-store contracts); it comes with wave 2. |
| `approvalcontract-accepts-a-second-claim` | No Python counterpart: the approval store (approvalStoreContract) contract lives in the reference's packages/testing/src/store-contracts.ts outside the lines ADR 0018 section 9 puts in the Python wave-1 subset of testing (which keeps only the run-store and conversation-store contracts); it comes with wave 2. |

## `lugos-provider-http`

Every planted fault is caught (75).

## `lugos-tools`

Every planted fault is caught (43).

| Reference fault | Why it has no Python counterpart |
|---|---|
| `schema-without-json-schema-throws-plain-error` | TypeScript-only construct: a Standard Schema validator passed alone, with no Standard JSON Schema form. Python has no Standard Schema; ToolInputSchema takes the JSON Schema and the validator, both required, so no such input exists at run time (decisions, 4 Dec, M15 T10 (2); parity map row ts-only). |
| `input-schema-uses-output-form` | TypeScript-only construct: the choice between the input and output forms of Standard JSON Schema's conversion (jsonSchema.input versus jsonSchema.output). Python has no Standard Schema and no conversion: ToolInputSchema.schema is the caller's JSON Schema, given as is, so whether a defaulted field is optional is the caller's schema, not lugos code (decisions, 4 Dec, M15 T10 (2)). That the model sees the schema unchanged is planted as input-schema-wrong-draft. |
| `preview-splits-surrogate-pair` | TypeScript-only construct: UTF-16 surrogate pairs. A JavaScript string is indexed by UTF-16 code units, so the reference guards against cutting between a high and a low surrogate; a Python str is indexed by code points, so text[:end] cannot split a character and truncate has no such guard to break (decisions, 4 Dec, M15 T10 (4)). The preview's character boundaries stay tested by FR-TL4's port. |

## Notes (written by hand after the summary)

- **Two core faults first survived** in the first full run, each a weakness of a ported test, not of the source: `resume-wrong-version-accepted` (the test built its version-2 state through `run_state_from_json`, which refuses it with `wire_invalid` before `Agent.run` sees it) and `default-parallel-eight` (awaiting an `asyncio.Event` already set does not yield, so the fifth tool never overlapped the fourth). `test_a_resume_mistake_throws` now also hands `run` a version-2 state built in memory, and `test_four_at_once_by_default` yields once after the wait, as an `await` does in the reference. `m15-faults-python-core.json` now comes from one full run of `scripts/ci-local.sh faults python core` after those changes (M15 T23, the judge's finding N-10), in which all 111 faults are caught.
- **Hangs.** A planted fault that leaves a test waiting forever is caught when the suite times out (the reference's runner has a per-test timeout; the Python suites have none). The report lists `(timeout …)` among such a fault's failures: core `output-request-format-text`, `ch-caller-signal-ignored`, `write-tool-not-journaled`, `hook-not-abortable`, `after-tool-interrupt-allowed`; testing `fakemodel-skips-the-first-turn`; several tools timeout faults. The testing and tools runs used a 600 s bound; the runner now uses 180 s, as the core report shows.

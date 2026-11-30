# ADR 0004 — Tools, retrieval, persisted approvals and scorers (M2)

- **Status:** Accepted by the agent under the delegation on 2026-11-30 at 01:15, after two independent reviews (proposed the same day)
- **Decider:** the agent, under the delegation of 2026-11-29 (19:33), after an independent review
- **Sources:**
  - [README](../../README.md) sections `tools`, `rag`, `hitl` and `evals`;
  - [requirements](../context/requirements.md) (U1, U2, U6, hard constraints) and [design](../context/design.md) (invariants 4 and 5);
  - [M2 specification](../context/plan.md#m2--specification);
  - M2 research of 2026-11-30: probes in the pinned Bun 1.4.5 and Node 22.23.5 images; the Standard Schema JSON Schema table; the pgvector README.

## Context

M2 turns the M1 core into something the first consumer can use for its reader conversation (U1) and its editorial review queue (U2), and measures it (U6). Four packages are involved: `@lugos/tools`, `@lugos/rag`, `@lugos/hitl` and the scorers of `@lugos/evals`. The README describes their intent. The research found five gaps:

- the core's approvals can only say `approved` or `denied`, so an edited input or a reviewer's reason cannot reach the model;
- merging filters as objects lets a caller key overwrite the mandatory one;
- a tool timeout reads real time;
- `dependency-graph.json` allows `zod` for tools, although nothing needs it;
- the M2 packages have no layers and no test edges.

## Decisions

### 1. Ports stay in the core

- **`VectorPort` and `ApprovalStore` are type-only ports in `@lugos/core`**, next to `EmbeddingPort`.
  - Reason: their contract suites live in `@lugos/testing`, which may depend only on the core (ADR 0003, section 5). The memory package (M5) also needs `VectorPort`.
- **`VectorPort`:**

  ```ts
  interface VectorPort {
    replaceDocument(document: { documentId: string; fingerprint: string; chunks: readonly VectorRecord[] }): Promise<void>
    fingerprint(documentId: string): Promise<string | undefined>
    deleteDocument(documentId: string): Promise<void>
    query(query: { vector: readonly number[]; topK: number; filter: Filter }): Promise<readonly VectorHit[]>
  }
  type FilterClause = Readonly<Record<string, string | number | boolean | null>> // equality on metadata keys
  type Filter = readonly FilterClause[] // every clause must hold (AND)
  // VectorRecord { id, documentId, content, metadata, vector }; VectorHit { id, documentId, content, metadata, similarity }
  ```

  - `replaceDocument` is atomic for the adapter: the document's old chunks disappear and the new ones appear together.
  - `similarity` is higher-is-better. A pgvector adapter returns `1 - (embedding <=> $1)` and expresses each clause as its own `metadata @> $n::jsonb`.
- **`ApprovalStore`** holds approval requests and the run states they belong to (section 4).
- **`matchesFilter(metadata, filter)`** is exported by the core: the one filter predicate (section 3), used by `memoryVectorPort`, by the retriever's second check and by scorers.
- **`toolError(code, message)`** is exported by the core. A tool returns it to produce a coded error result without throwing, because expected outcomes are values. The returned value carries a private brand that the core recognises.

### 2. `@lugos/tools`: `defineTool`

- **No runtime dependency.** `defineTool` accepts either a Standard Schema that also implements Standard JSON Schema (the `~standard.jsonSchema` extension), or `{ schema, validate }`. That is the same rule the core applies to `output`.
  - The model receives the schema's **input** form (draft 2020-12). Input and output forms differ, for example on defaults.
  - The `zod` edge is removed from `dependency-graph.json`. `zod` 4.6.7 (MIT, no dependencies) becomes a root **development** dependency, used by examples and tests to show real use.
- **What `defineTool` adds** to the core `Tool` interface:
  - schema conversion;
  - optional **output validation**: an invalid result becomes an error result with code `output_invalid`;
  - a **timeout**;
  - a **result size cap**.
- **Timeout.**
  - `timeoutMs` aborts the tool's own signal and returns an error result with code `tool_timeout`. The run continues.
  - The timer comes from an injectable `timeoutSignal: (ms) => AbortSignal`, which defaults to `AbortSignal.timeout`. Tests stay deterministic, and the core's `Clock` port does not grow.
  - A run abort still ends the run with `aborted` (ADR 0002, section 4).
- **Result size cap.**
  - When the JSON text of a result exceeds `maxResultBytes`, the result becomes `{ truncated: true, originalBytes, preview }`.
  - `preview` is a prefix of the JSON text that never splits a UTF-8 character. It is sized so that the whole replacement, once serialized, stays within the cap.
  - The replacement is valid JSON, unlike a cut JSON text.
- **Error results carry a stable code.** This needs a **core change** (breaking, task T2c): the output of an error or denied tool result becomes `{ code, message }`, where `code` is one of `input_invalid`, `output_invalid`, `tool_timeout`, `tool_failed`, `unknown_tool` or `denied`. The model and the scorers can then tell the cases apart. The core produces `input_invalid`, `unknown_tool`, `tool_failed` and `denied`; `defineTool` produces `output_invalid` and `tool_timeout` by returning `toolError(…)`.
- **Minimum cap.** A `maxResultBytes` smaller than the serialized replacement of an empty preview throws `LugosConfigError` at definition.
- **Real time.** `timeoutSignal` defaults to `AbortSignal.timeout`, which reads real time outside `Clock`. This is accepted because the factory is injectable and tests inject it.

### 3. `@lugos/rag`: retrieval that cannot leave its boundaries

- **Filter semantics** are one shared predicate, used both by `memoryVectorPort` and by the retriever's second check:
  - a clause holds when, for each of its own keys, the metadata has that own key with a strictly equal value;
  - a missing key never matches, not even `null`. This is how pgvector's `@>` behaves.
- **Mandatory filter.**
  - A retriever is created with `mandatoryFilter`, either a `Filter` or a function of the run's `context` that returns one.
  - **Fail closed.** An empty mandatory filter, or an empty clause, throws `LugosConfigError` at construction. When the context function returns one at run time, the retrieval tool returns `toolError('tool_failed', …)` and retrieves nothing.
  - The query sent to `VectorPort` is the **concatenation** of the mandatory clauses and the caller's or model's clauses. Filters are never merged as objects, so a key the model sets cannot replace a mandatory key. Conflicting values return nothing.
  - **Defense in depth:** the retriever checks every hit against the mandatory clauses again and drops the ones that fail. An adapter that ignores filters still cannot leak a draft.
  - Property tests over seeded cases cover conflicting keys, `__proto__`, empty filters and an adapter that ignores filters (invariant 4).
- **Similarity and abstention.**
  - Hits are ordered by similarity, at most `topK`.
  - Passages are the hits at or above `minSimilarity`, when it is set. The result abstains exactly when no passage remains: `{ abstain: true, passages: [] }`.
  - Equal similarities are ordered by `id`, so reports are deterministic.
  - lugos ships **no default threshold**: the right value depends on the embedding model and is calibrated by the caller on out-of-corpus questions.
- **Passages and citations.** Each passage is `{ id, documentId, content, similarity, source }`, where `source` is the metadata the caller chose to expose.
  - `retrievalTool(retriever, options)` exposes the retriever as a `read` tool. Its result is `{ abstain, passages }`, the citation shape that scorers read from `tool.result` events.
  - Passages travel in `tool` parts only (invariant 3).
- **Chunking.**
  - One Markdown-aware chunker. It splits on ATX headings and never inside fenced code, then splits sections on paragraph, line and word boundaries to at most `size` characters.
  - Consecutive chunks of a section overlap by **at most** `overlap` characters, cut on a boundary.
  - A fenced block or a single word longer than `size` becomes one chunk that may exceed `size`.
  - Sizes count Unicode code points, so no tokenizer is needed.
  - `overlap ≥ size` throws `LugosConfigError`.
  - Each chunk keeps its heading path in metadata.
  - A recursive plain-text chunker is deferred.
- **Indexing that skips unchanged documents.**
  - `indexDocuments` computes a fingerprint: SHA-256, through `crypto.subtle`, of the normalized text (NFC, LF line endings), the document's metadata as canonical JSON, the chunker options and the embedding model id. (Metadata added during M2 T6, see decisions.md 03:10, 30 Nov: otherwise a document whose status changes but whose text does not would stay indexed with its old metadata.)
  - An unchanged fingerprint embeds nothing.
  - A changed document is re-chunked, re-embedded **whole** and replaced atomically. Chunk ids are `${documentId}#${index}`.
  - Re-embedding only the changed chunks is deferred: articles are small, and the whole-document rule removes every stale-chunk case.

### 4. `@lugos/hitl`: approvals that survive a restart

- **Core change: a model call that was never sent is not charged.** An `error` stream part may carry `requestSent: false`, and so may a rejection's error. The core then charges nothing for that model call. Otherwise the worst-case rule of 2026-11-29 (23:45) applies. When a credential fails on a retry after an earlier attempt was sent, the provider reports `requestSent: true`, so the conservative charge applies.
- **Core change: approvals carry an answer.** `Approvals` becomes `Record<requestId, { answer: 'approved'; input?: JsonValue } | { answer: 'denied'; reason?: string }>`.
  - An approved answer with `input` runs the tool with that edited input, validated again; an invalid edit becomes an `input_invalid` error result.
    - The model's original tool call stays in the transcript unchanged.
    - The tool result sent to the model is `{ editedInput, output }`, so the model knows the approver changed its input.
    - `beforeTool` does not run again: the approver's answer comes after the hooks.
  - A denied answer gives a `denied` error result whose message is the `reason`, or a default text.
  - This is a breaking change of the 0.x API, with a changeset.
- **Statuses.** `pending` moves to exactly one terminal status: `approved`, `edited` (approved with a new input), `denied` or `expired`. Terminal statuses never change. *Denied* replaces the README's *rejected*, following the glossary.
- **Records.** Each record holds:
  - `requestId`, `runId`, `callId`, `toolName`, `input` and `effect`;
  - `assignees`, `createdAt` and `expiresAt`;
  - `status`, `answeredBy`, `answeredAt`, `reason`, `editedInput` and `version`.

  Ids and times come from `IdGen` and `Clock`. These fields are the audit trail: who answered what, and when.
- **Expiry needs no timer.**
  - A pending request whose `expiresAt` has passed counts as `expired` whenever it is read.
  - Answering it returns `{ kind: 'expired', record }`.
  - Resuming treats it as denied, with the reason `expired`.
- **Answers, in two layers.**
  - **The store** offers compare-and-set on `version`: a stale version returns `{ kind: 'conflict', record }`, a value rather than an exception.
  - **`hitl`** owns idempotency: repeating the same answer (same actor, same answer, same edited input) returns the stored record, and a different answer to a terminal request returns `{ kind: 'conflict', record }`.
  - `put` of an existing `requestId` returns a conflict value too, so restarted id generators cannot overwrite records.
- **Repeated interrupts.** A resumed run may be interrupted again.
  - `saveRun` keeps the run's **latest** state.
  - `resumeOptions` considers only the requests pending in that state, not every record of the run.
- **Resuming happens once.**
  - `resumeOptions` claims the run through the port's `claimRun(runId, version)`, a compare-and-set on the run record.
  - A second caller gets `{ ready: false, reason: 'claimed' }`, so an approved tool never runs twice.
  - `saveRun` after a new interrupt stores a new state with a new version, so the next resume can claim it.
  - A claim is never released automatically. After a crash during a resume, the caller resumes again from its own copy of the state, which is a deliberate act.
- **Optional fields.** `effect` and `callId` are optional on a record: a middleware interrupt has no tool call.
- **The `ApprovalStore` port:**
  - `saveRun(runId, state)`, `loadRun(runId)` (returns the state with its `version` and `claimed` flag) and `claimRun(runId, version)` (compare-and-set) hold the latest `SerializedRunState` of a run;
  - `put(record)`, `get(requestId)`, `answer(requestId, version, update)`, `pendingFor({ assignee? })` and `forRun(runId)`.
- **The hitl API:** `createApprovals({ store, clock })` provides:
  - `record(interrupt, { assignees, ttlMs })`, which stores the run's state and its requests from the `interrupt` events;
  - `answer(requestId, { actor, answer, reason?, input? })`;
  - `resumeOptions(runId)`, which returns `{ ready: true, resume, approvals }` only when every request pending in the run's latest state has a terminal status, and `{ ready: false, pending }` or `{ ready: false, reason: 'claimed' }` otherwise;
  - `queue({ assignee })`.
- **One store per concern.** `ApprovalStore` is specific to approvals. Workflow suspension (M5) gets its own port, so there is no generic `Store` interface. This closes open question 5 of [design.md](../context/design.md).
  - The port lives in the core because its contract suite lives in `@lugos/testing`, which depends only on the core.
  - Its record type uses only core vocabulary (requests, runs, answers).
- **Reference store.** lugos ships `memoryApprovalStore()`, with `toJSON()` and `fromJSON()` so tests can simulate a restart. Durable stores (SQL, key-value) are the caller's adapters and pass `approvalStoreContract` from `@lugos/testing`. lugos ships no storage engine.
- **Restart.** The M2 exit criterion "an approval survives a process restart and the run resumes" is shown as follows:
  - a run is interrupted;
  - the store is serialized to JSON;
  - a **new** agent instance and a **new** store, restored from the JSON, answer the request and resume the run;
  - the run ends with its original `runId`.

### 5. `@lugos/evals` (scorers only in M2)

- **Scope.** The package is created now with `defineScorer`, five deterministic scorers and `runGoldenSet`. LLM judges, JSONL datasets, Markdown reports and CI thresholds stay in M4.
- **Scorer results.** A scorer returns `{ score: number }` in [0, 1], or `{ notScored: reason }`, which is never counted as 0.
- **The five scorers:**
  - `abstainedCorrectly({ abstained })`: the expected `shouldAbstain` compared with the observed abstention, read by a caller accessor `abstained(run) => boolean`. Whether a model that answers after the retriever abstained counts as abstaining is the application's definition;
  - `citationsInContext({ cited })`: the share of cited passage ids that were retrieved in that run. Retrieved ids come from `tool.result` events. The cited ids come from a caller accessor `cited(result) => readonly string[]`, because the answer's format (text, structured output, UI blocks) is the application's;
  - `noForbiddenSource`: 1 when no retrieved or cited passage matches the forbidden set or predicate;
  - `schemaValid`: the output validates against the given schema;
  - ~~`costUnder`: the run's cost is within a limit.~~ Removed on 2026-11-30 with every cost ([ADR 0002, amendment of 2026-11-30](0002-core-runtime-and-provider-contract.md#amendment-2026-11-30-budget-reduced-to-a-mechanism)): a caller's own limit is a `defineScorer` over `result.usage`.
- **Inputs.** Scorers take a run's events and its `RunResult`. They read passages through the documented citation shape (section 3), so `evals` needs no edge to `rag`.
  - They unwrap an edited result's `output` (section 4).
  - A retrieval result that was truncated (section 2) makes `citationsInContext` and `noForbiddenSource` return `notScored`, so a hidden passage can never pass.
- **`runGoldenSet({ cases, run, scorers })`** runs each case, scores it, and returns a JSON report: totals, per-scorer means over scored cases, and counts of unscored cases.
- **The golden set lives in `examples/golden-set/`**, where it can import every package. It holds a **synthetic corpus written for lugos**: about 20 short articles, published and draft, and 30 questions, 10 of them out of corpus. It contains no consumer data.
  - It runs offline with scripted models (`fakeModel`) and a deterministic embedder from `@lugos/testing`. In M2, "runs offline in replay" means exactly this. Abstention is then scripted, so the set exercises retrieval, filters and scoring rather than model quality.
  - Recording provider cassettes for it is a paid call and waits for the maintainer's approval.

### 6. Testing support and graph

- **`@lugos/testing` gains:**
  - `seededRandom(seed)` (moved from the core's test support);
  - `hashEmbedder(dimensions)`: a deterministic `EmbeddingPort` built on token hashing;
  - `memoryVectorPort()`;
  - the contract suites `vectorPortContract` and `approvalStoreContract`.
- **`dependency-graph.json`** (a design change that this ADR authorizes):
  - `tools` loses `zod`;
  - `tools`, `rag`, `hitl` and `evals` get a `test` edge to `@lugos/testing`;
  - each gets the layers `domain` → `runtime`, with `domain` pure;
  - `rag` and `hitl` already depend only on the core.
- **Size budgets in non-test lines:** tools ≤ 500, rag ≤ 900, hitl ≤ 700, evals ≤ 400 for M2; testing may grow to 1,100. The core grows by at most about 150 lines.

## Consequences

- **Public API changes:**
  - the core gains `VectorPort`, `ApprovalStore`, `Filter`, the answer form of `Approvals` (breaking) and coded error results (breaking);
  - four packages get their first API.

  Each change comes with snapshots, READMEs and changesets.
- **Defense in depth on the mandatory filter** costs one predicate check per hit and makes invariant 4 independent of adapter quality.
- **Deferred:**
  - per-chunk re-embedding;
  - plain-text and token-based chunkers;
  - reranking and hybrid search;
  - workflow suspension in hitl (M5);
  - LLM-judge scorers, JSONL datasets and CI thresholds (M4);
  - provider cassettes for the golden set (needs approval).

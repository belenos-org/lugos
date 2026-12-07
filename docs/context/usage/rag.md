# Usage registry: `@lugos/rag`

M10, tasks T3 and T4 (D-1). The writer's map from user tasks to exports, guide sections and usage tests, and the decision on every test that existed before M10. Fault reports:

- [rag.baseline.json](rag.baseline.json): the catalogue [`scripts/faults/rag.json`](../../../scripts/faults/rag.json) on the suite before M10;
- [rag.writer.json](rag.writer.json): the same catalogue on the final suite, which is the usage tests only;
- [rag-challenger.writer.json](rag-challenger.writer.json): the challenger's twelve faults (the catalogue in [rag.challenge.md](rag.challenge.md)) on the final suite.

## Summary

| | Before | After T3 | After T4 |
|---|---|---|---|
| Test files | 10 (3 acceptance, 7 unit) and a support module | 6 usage, 6 unit, the support module | 6 usage files and `exclusions.json` |
| Test cases | 44 (6 acceptance, 38 unit) | 61 (24 usage, 37 unit) | 29 usage |
| Catalogue faults caught | 49 / 54 | 54 / 54 | 54 / 54 |
| Challenger faults caught | — | 2 / 12 | 12 / 12 |
| Coverage of `packages/rag/src` on Node | 100 % lines, 94.61 % branches | the same | 100 % lines, 94.61 % branches, from the usage tests alone |
| Exports used by a usage test | — | 18 / 18 | 18 / 18, no exclusion |
| Criterion IDs | FR-R1 to FR-R5, FR-G1 in `test/acceptance/` | in `test/usage/` | in `test/usage/` |

Every fault caught by the baseline is caught by the final suite (FR-USE4), and the five baseline survivors are caught too. `exclusions.json` is `{}`: every export of the entry point is used.

**Why the unit tests went in T4.** After T3 they stayed only to carry the Node coverage of `src/`, because usage tests imported `dist/`. Main commit 44883bc (decisions, 23:30, 2 Dec) makes Vitest resolve `@lugos/*` to `src/`, so the usage tests carry the coverage. The usage tests alone catch every fault the unit tests caught, and reach the same coverage once three cases were added for the branches the unit tests alone reached (nested metadata in another key order, the same hits in reverse order, and search results without the citation shape). No unit test was a regression test of a fixed defect, a contract or a conformance case.

## User tasks

| User task | Exports it uses | Guide section | Usage test |
|---|---|---|---|
| Cut a Markdown document into chunks | `chunkMarkdown`, `Chunk`, `ChunkOptions` | [The steps](../../guides/rag.md#the-steps), step 1 | [chunk-a-markdown-document](../../../typescript/packages/rag/test/usage/chunk-a-markdown-document.test.ts) |
| Index documents, and index them again when they change | `indexDocuments`, `IndexOptions`, `IndexReport`, `SourceDocument`, `chunkMarkdown` | [Failure cases](../../guides/rag.md#failure-cases) | [index-documents](../../../typescript/packages/rag/test/usage/index-documents.test.ts) |
| Retrieve passages, or abstain | `retriever`, `Retriever`, `RetrieverOptions`, `RetrieveOptions`, `Retrieval`, `Passage`, `indexDocuments` | [A complete program](../../guides/rag.md#a-complete-program), step 4 | [retrieve-passages](../../../typescript/packages/rag/test/usage/retrieve-passages.test.ts) |
| Restrict retrieval with a mandatory filter | `retriever`, `MandatoryFilter` | [The steps](../../guides/rag.md#the-steps), step 2 | [restrict-retrieval-with-a-mandatory-filter](../../../typescript/packages/rag/test/usage/restrict-retrieval-with-a-mandatory-filter.test.ts) |
| Give the model a search tool | `retrievalTool`, `RetrievalInput`, `MandatoryFilter`, `retriever`, `indexDocuments` | [The steps](../../guides/rag.md#the-steps), step 3 | [give-the-model-a-search-tool](../../../typescript/packages/rag/test/usage/give-the-model-a-search-tool.test.ts) |
| Make the model cite only retrieved passages | `groundedCitations`, `GroundedCitationsOptions`, `retrievalTool`, `RetrievalInput`, `retriever`, `indexDocuments` | [The steps](../../guides/rag.md#the-steps), step 5 | [cite-only-retrieved-passages](../../../typescript/packages/rag/test/usage/cite-only-retrieved-passages.test.ts) |

## Usage tests and what they alone guard

"Alone" lists the faults, of the catalogue and of the challenger, that no other test catches, from rag.writer.json and rag-challenger.writer.json (FR-USE5). A test that alone catches no fault is kept for the reason given.

| Usage test | Faults it alone catches | Kept because |
|---|---|---|
| chunk: FR-R4 | chunk-drops-text-before-first-heading | carries FR-R4 |
| chunk: paragraph, line, word cuts; code points | chunk-exceeds-size-by-one, chunk-ignores-paragraph-boundary | faults |
| chunk: heading levels, closing hashes, `C#`, fences, unclosed fence | ch-fence-closes-with-info-string, ch-heading-strips-hash-suffix | faults |
| chunk: CR/CRLF, empty document, overlap that would not fit | — | documents line endings, empty sections and when no overlap is repeated; catches chunk-ignores-overlap and chunk-overlap-exceeds-option with others |
| chunk: invalid options | chunk-accepts-fractional-size | faults; also shows the `@ts-expect-error` on a missing overlap |
| index: FR-R5 | fingerprint-keeps-crlf | carries FR-R5 |
| index: a corpus re-indexed with an unchanged, an edited and a new document | ch-index-stops-after-unchanged | faults |
| index: metadata (nested, in another key order), chunk options, model id change | ch-fingerprint-ignores-overlap, fingerprint-ignores-chunk-size, fingerprint-ignores-embedding-model, fingerprint-ignores-metadata, index-drops-heading-path | faults |
| index: wrong embedding count | index-accepts-extra-embeddings, index-wrong-error-code | faults |
| index: abort signal | index-ignores-signal | faults |
| index: document that becomes empty | — | documents that an emptied document is replaced by no chunks with no embedding model call, and the fingerprint's form (64 hexadecimal digits) |
| retrieve: three indexed articles, ranking, `topK`, empty source, calibrated abstention | ch-retriever-embeds-fixed-text, ch-retriever-queries-top-one, ch-source-defaults-to-all-metadata | faults |
| retrieve: FR-R3 | min-similarity-excludes-equal, passages-ties-not-ordered-by-id, top-k-off-by-one | carries FR-R3 |
| retrieve: invalid topK, minSimilarity, missing embedding | retriever-accepts-infinite-min-similarity, retriever-accepts-zero-top-k | faults |
| retrieve: abort signal | — | documents the signal of a direct `retrieve`; retriever-ignores-signal is also caught by the tool's abort test |
| retrieve: sourceKeys and hits outside the filter | — | documents `sourceKeys` with absent and inherited keys; catches source-exposes-all-metadata and hits-not-rechecked with others |
| filter: FR-R1 | mandatory-accepts-empty-clause | carries FR-R1 |
| filter: one retriever shared by tenants a, b, a | mandatory-function-without-context-not-config-error | faults; with the tool test, catches ch-mandatory-function-remembered |
| filter: caller changes the filter object later | mandatory-filter-not-copied | faults |
| tool: FR-R2 | tool-effect-not-read | carries FR-R2 |
| tool: one agent for tenants a then b, renamed tool, model filter with null, number and boolean | ch-tool-refuses-null-filter-value, tool-drops-run-context, tool-ignores-name-option | faults |
| tool: tool errors (no context, empty filter, invalid input, adapter failure) | tool-accepts-nested-filter, tool-failure-wrong-code | faults |
| tool: run aborted during the embedding | ch-tool-drops-signal | faults |
| cite: FR-G1 | — | carries FR-G1 |
| cite: another tool's citation-shaped result | grounding-accepts-any-tool-result | faults |
| cite: renamed tool and custom feedback | grounding-feedback-repeats-ids, grounding-ignores-custom-feedback | faults |
| cite: edited search query | grounding-edited-result-not-unwrapped | faults |
| cite: one agent, two runs | ch-grounding-remembers-other-runs | faults |
| cite: results without the citation shape | — | sole guard, since the unit tests went, of the fail-closed reading of truncated, malformed and error results of a `search` tool the application wrote (README: "a result without the citation shape … retrieves nothing") |

## Pre-existing tests

"Faults it caught" comes from [rag.baseline.json](rag.baseline.json); "Usage tests that catch them" from [rag.writer.json](rag.writer.json). Every listed fault is still caught.

### Acceptance tests: rewritten as usage tests, then deleted

They imported `../../src/index.ts` and `test/support/doubles.ts`. 

| Test | Decision | Reason | Faults it caught | Usage tests that catch them |
|---|---|---|---|---|
| `acceptance/retrieval` FR-R1 | rewritten | the same seeded oracle as a complete program, the faulty store written in the file | filters-merged-not-concatenated, hits-not-rechecked, mandatory-accepts-empty-clause, mandatory-accepts-empty-filter, retriever-ignores-caller-filter | filter: FR-R1 (all five) |
| `acceptance/retrieval` FR-R2 | rewritten | moved to the search-tool task; also asserts the default name `search` and the passage id | filters-merged-not-concatenated, index-drops-document-metadata, passage-document-id-is-chunk-id, retriever-ignores-caller-filter, tool-effect-not-read, tool-ignores-model-filter | tool: FR-R2 (all six) |
| `acceptance/retrieval` FR-R3 | rewritten | adds a hit exactly at `minSimilarity` | abstain-follows-hits, passage-document-id-is-chunk-id, passages-ascending-similarity, passages-ties-not-ordered-by-id, source-exposes-all-metadata, top-k-off-by-one | retrieve: FR-R3 (all six) |
| `acceptance/indexing` FR-R4 | rewritten | an article with its exact expected chunks instead of a generated document checked by invariants | chunk-accepts-overlap-equal-to-size, chunk-drops-last-word, chunk-drops-text-before-first-heading, chunk-ignores-overlap, chunk-overlap-exceeds-option, chunk-sibling-heading-nests, chunk-splits-backtick-fence | chunk: FR-R4 (all seven) |
| `acceptance/indexing` FR-R5 | rewritten | the recording embedder and store written in the file | fingerprint-keeps-crlf, index-chunk-ids-start-at-one, index-reembeds-unchanged-document, index-reports-unchanged-as-indexed | index: FR-R5 (all four) |
| `acceptance/grounding` FR-G1 | rewritten | the same five runs, helpers in the file | grounding-default-feedback-omits-ids, grounding-default-tool-not-search, grounding-lets-one-ungrounded-id-pass, index-chunk-ids-start-at-one, index-drops-document-metadata, tool-default-name-not-search | cite: FR-G1 (all six) |

### Unit tests

| Test | Decision | Reason | Faults it caught | Usage tests that catch them |
|---|---|---|---|---|
| `unit/entry-point`: the export list | deleted (T3) | the `api/rag.d.ts` snapshot and `check-usage` pin the export list; no fault | — | — |
| `unit/chunker` (10 cases) | deleted (T4) | every case is shown by a chunk usage test (boundaries, code points, headings, fences, CR/CRLF, empty sections, overlap fit, invalid options) | chunk-drops-last-word, chunk-exceeds-size-by-one, chunk-ignores-overlap, chunk-overlap-exceeds-option, chunk-sibling-heading-nests, chunk-ignores-paragraph-boundary, chunk-accepts-fractional-size, chunk-accepts-overlap-equal-to-size | chunk: all five; index: wrong count |
| `unit/filter` (7 cases) | deleted (T4) | empty filters and conflicting keys in FR-R1 and FR-R2, the copy as "the caller changes the object later", `__proto__` in FR-R1's seeded clauses, selection in FR-R3 (ties in both orders) and the sourceKeys test; the `Object.isFrozen` detail is not observable | mandatory-accepts-empty-clause, mandatory-accepts-empty-filter, mandatory-filter-not-copied, filters-merged-not-concatenated, hits-not-rechecked, source-exposes-all-metadata, min-similarity-excludes-equal, passages-ties-not-ordered-by-id | filter: all three; retrieve: FR-R3, sourceKeys; tool: FR-R2, one agent for a then b |
| `unit/fingerprint` (3 cases) | deleted (T4) | NFC and LF in FR-R5; what the fingerprint covers, and nested key order, in the metadata/options/model test. The exact SHA-256 of `abc` is not a public guarantee (the fingerprint's preimage is internal): the usage test checks the stored fingerprint's form | fingerprint-ignores-embedding-model, fingerprint-ignores-metadata, fingerprint-keeps-crlf | index: FR-R5, metadata/options/model change |
| `unit/grounding` (7 cases) | deleted (T4) | each shape moved into a cite usage test, the malformed ones into "results without the citation shape"; that the middleware has only `afterModel` is not a public guarantee | grounding-edited-result-not-unwrapped, grounding-accepts-any-tool-result, grounding-feedback-repeats-ids, grounding-default-feedback-omits-ids, grounding-default-tool-not-search, grounding-ignores-custom-feedback, grounding-lets-one-ungrounded-id-pass | cite: all |
| `unit/indexing` (3 cases) | deleted (T4) | metadata change, emptied document and wrong count have usage tests | fingerprint-ignores-metadata, index-drops-document-metadata, index-drops-heading-path, index-reembeds-unchanged-document, index-reports-unchanged-as-indexed, chunk-accepts-overlap-equal-to-size, index-wrong-error-code | index: FR-R5, metadata/options/model change, wrong count, emptied document |
| `unit/retriever` (7 cases) | deleted (T4) | each case has a retrieve, filter or tool usage test | retriever-accepts-zero-top-k, hits-not-rechecked, mandatory-accepts-empty-filter, mandatory-function-result-unchecked, mandatory-function-without-context-not-config-error, filters-merged-not-concatenated, retriever-ignores-caller-filter, tool-drops-run-context, tool-ignores-model-filter, tool-ignores-name-option, tool-failure-wrong-code, tool-accepts-nested-filter, tool-default-name-not-search | retrieve: invalid options; filter: shared retriever; tool: all |

`test/support/doubles.ts` is deleted with the unit tests that used it: each usage test writes its own adapters, as an application would.

## Baseline survivors

All five are caught now, by usage tests:

| Fault | Caught by |
|---|---|
| fingerprint-ignores-chunk-size | index: metadata, chunk options, model id change (re-chunked with size 100) |
| index-accepts-extra-embeddings | index: wrong embedding count (an embedder that returns one embedding too many) |
| index-ignores-signal | index: abort signal (an adapter that honours its signal) |
| retriever-accepts-infinite-min-similarity | retrieve: invalid options (`±Infinity`) |
| retriever-ignores-signal | retrieve: abort signal |

No catalogue entry looks wrong, and no defect was found in `src/`. The twelve faults of the challenger (T4, [rag.challenge.md](rag.challenge.md)) are all caught too.

## Exclusions

None: all 18 exports of `@lugos/rag` are used by at least one usage test (`check-usage`: 18/18 used, 0 excluded, 0 missing).

## T5 minimality

Main 8efc6c3 merged (fast-forward). `bun scripts/faults.ts rag --out docs/context/usage/rag.final.json` gives 66 of 66 faults caught (the 54 of the catalogue and the 12 of the challenger), the same outcomes as main's `rag.final.json`. `bun scripts/minimality.ts docs/context/usage/rag.final.json --out <file>` lists the 29 tests and flags none of them `**none**`. Main's `minimality.md` flags no rag test either. Five tests catch no fault alone, but each one's file is the only usage file to use some exports, and each has the reason recorded above: CR/CRLF and empty sections, the emptied document, the direct retrieval abort, `sourceKeys`, and results without the citation shape. No test was renamed, merged or deleted, and no fault was added. Tests: 29 before and after.

## T6 cold reader

T6 cold reader (`lugos-aj9.6`, FR-USE7): retrieve-passages's first test now explains that `mandatoryFilter` is required (an empty one throws) and why, and shows a passage carrying its section heading through `sourceKeys: ['headingPath']`. Report: [rag.final.json](rag.final.json), 66 of 66 caught, none lost.

## Judge findings

M10 judgment (`lugos-aj9.7`): **F8:** two titles over 400 characters (FR-R4, FR-G1) are now at most 300, their criterion IDs kept. `src/` unchanged. Report: [rag.final.json](rag.final.json), 66 of 66 caught, none lost.

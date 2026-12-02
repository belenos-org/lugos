# Usage registry: `@lugos/rag`

M10, task T3 (D-1). The writer's map from user tasks to exports, guide sections and usage tests, and the decision on every test that existed before M10. Fault reports, all from the catalogue [`scripts/faults/rag.json`](../../../scripts/faults/rag.json):

- [rag.baseline.json](rag.baseline.json): the suite before M10;
- [rag.writer.json](rag.writer.json): the final suite (usage tests and the kept internal tests);
- [rag.usage-only.json](rag.usage-only.json): the usage tests alone (the internal tests moved aside for that run), to show that they document every guarantee of the catalogue on their own.

## Summary

| | Before | After |
|---|---|---|
| Test files | 10 test files (3 acceptance, 7 unit) and a support module | 6 usage files, 6 unit files, the support module, `test/usage/exclusions.json` |
| Test cases | 44 (6 acceptance, 38 unit) | 61 (24 usage, 37 unit) |
| Faults caught / catalogue | 49 / 54 | 54 / 54 (usage tests alone: 54 / 54) |
| Coverage of `packages/rag/src` on Node | 100 % lines, 94.61 % branches | 100 % lines, 94.61 % branches |
| Exports used by a usage test | — | 18 / 18, no exclusion |
| Criterion IDs | FR-R1 to FR-R5, FR-G1 in `test/acceptance/` | the same, in `test/usage/` |

Every fault caught by the baseline is caught by the final suite (FR-USE4), and the five baseline survivors are caught too. `exclusions.json` is `{}`: every export of the entry point is used.

**Why the unit tests stay.** Usage tests import `@lugos/rag`, which resolves to `dist/`, so Vitest's coverage of `packages/rag/src/**` (90 % of lines and 85 % of branches, per package, in `vitest.config.ts`) counts only tests that import sources (decisions, 21:23, 2 Dec: a source-importing test is removed only if the thresholds hold). With the usage tests alone the package measures 0 %. The six source-importing unit files give 100 % of lines and 94.61 % of branches; the smallest subset that passes the thresholds (dropping `unit/fingerprint`) leaves 92.21 % of branches and loses the only checks of the SHA-256 value and of the key-order canonicalization, so all six stay. If the coverage is one day measured through `dist/` (source maps) or the usage tests run against `src/`, the unit tests become removable: every fault they catch is caught by the usage tests alone (see rag.usage-only.json).

## User tasks

| User task | Exports it uses | Guide section | Usage test |
|---|---|---|---|
| Cut a Markdown document into chunks | `chunkMarkdown`, `Chunk`, `ChunkOptions` | [The steps](../../guides/rag.md#the-steps), step 1 | [chunk-a-markdown-document](../../../packages/rag/test/usage/chunk-a-markdown-document.test.ts) |
| Index documents, and index them again when they change | `indexDocuments`, `IndexOptions`, `IndexReport`, `SourceDocument`, `chunkMarkdown` | [Failure cases](../../guides/rag.md#failure-cases) | [index-documents](../../../packages/rag/test/usage/index-documents.test.ts) |
| Retrieve passages, or abstain | `retriever`, `Retriever`, `RetrieverOptions`, `RetrieveOptions`, `Retrieval`, `Passage` | [A complete program](../../guides/rag.md#a-complete-program), step 4 | [retrieve-passages](../../../packages/rag/test/usage/retrieve-passages.test.ts) |
| Restrict retrieval with a mandatory filter | `retriever`, `MandatoryFilter` | [The steps](../../guides/rag.md#the-steps), step 2 | [restrict-retrieval-with-a-mandatory-filter](../../../packages/rag/test/usage/restrict-retrieval-with-a-mandatory-filter.test.ts) |
| Give the model a search tool | `retrievalTool`, `RetrievalInput`, `MandatoryFilter`, `retriever`, `indexDocuments` | [The steps](../../guides/rag.md#the-steps), step 3 | [give-the-model-a-search-tool](../../../packages/rag/test/usage/give-the-model-a-search-tool.test.ts) |
| Make the model cite only retrieved passages | `groundedCitations`, `GroundedCitationsOptions`, `retrievalTool`, `RetrievalInput`, `retriever`, `indexDocuments` | [The steps](../../guides/rag.md#the-steps), step 5 | [cite-only-retrieved-passages](../../../packages/rag/test/usage/cite-only-retrieved-passages.test.ts) |

## Usage tests and what they alone guard

"Alone" lists the faults no other usage test catches, from [rag.usage-only.json](rag.usage-only.json) (FR-USE5). A test that alone catches no fault is kept for the reason given.

| Usage test | Faults it alone catches | Kept because |
|---|---|---|
| chunk: FR-R4 | chunk-drops-text-before-first-heading, chunk-splits-backtick-fence | carries FR-R4 |
| chunk: paragraph, line, word cuts; code points | chunk-exceeds-size-by-one, chunk-ignores-paragraph-boundary | faults |
| chunk: heading levels, closing hashes, fences, unclosed fence | — | documents how headings and fences split a user's Markdown (README: "sections start at ATX headings outside fenced code"); catches chunk-sibling-heading-nests and chunk-drops-last-word with others |
| chunk: CR/CRLF, empty document, overlap that would not fit | — | documents line endings, empty sections and when no overlap is repeated; catches chunk-ignores-overlap and chunk-overlap-exceeds-option with others |
| chunk: invalid options | chunk-accepts-fractional-size | faults; also shows the `@ts-expect-error` on a missing overlap |
| index: FR-R5 | fingerprint-keeps-crlf | carries FR-R5 |
| index: metadata, chunk options, model id change | fingerprint-ignores-chunk-size, fingerprint-ignores-embedding-model, fingerprint-ignores-metadata, index-drops-heading-path | faults |
| index: wrong embedding count | index-accepts-extra-embeddings, index-wrong-error-code | faults |
| index: abort signal | index-ignores-signal | faults |
| index: document that becomes empty | — | documents that an emptied document is replaced by no chunks with no embedding model call, and the fingerprint's form (64 hexadecimal digits) |
| retrieve: FR-R3 | abstain-follows-hits, min-similarity-excludes-equal, passages-ties-not-ordered-by-id, top-k-off-by-one | carries FR-R3 |
| retrieve: invalid topK, minSimilarity, missing embedding | retriever-accepts-infinite-min-similarity, retriever-accepts-zero-top-k | faults |
| retrieve: abort signal | retriever-ignores-signal | faults |
| retrieve: sourceKeys and hits outside the filter | — | documents `sourceKeys` with absent and inherited keys; catches source-exposes-all-metadata and hits-not-rechecked with others |
| filter: FR-R1 | mandatory-accepts-empty-clause | carries FR-R1 |
| filter: from the caller's context | mandatory-function-without-context-not-config-error | faults |
| filter: caller changes the filter object later | mandatory-filter-not-copied | faults |
| tool: FR-R2 | tool-effect-not-read | carries FR-R2 |
| tool: context, model filter, renamed tool | tool-drops-run-context, tool-ignores-name-option | faults |
| tool: tool errors (no context, empty filter, invalid input, adapter failure) | tool-accepts-nested-filter, tool-failure-wrong-code | faults |
| cite: FR-G1 | — | carries FR-G1 |
| cite: another tool's citation-shaped result | grounding-accepts-any-tool-result | faults |
| cite: renamed tool and custom feedback | grounding-feedback-repeats-ids, grounding-ignores-custom-feedback | faults |
| cite: edited search query | grounding-edited-result-not-unwrapped | faults |

## Pre-existing tests

"Faults it caught" comes from [rag.baseline.json](rag.baseline.json); "Usage tests that catch them" from [rag.usage-only.json](rag.usage-only.json). Every listed fault is still caught, by the usage tests and, for the kept tests, by the test itself.

### Acceptance tests: rewritten as usage tests, then deleted

They imported `../../src/index.ts` and `test/support/doubles.ts`. Without them the coverage of `src/` is unchanged (the unit tests alone give 100 % / 94.61 %).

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
| `unit/entry-point`: the export list | deleted | the `api/rag.d.ts` snapshot and `check-usage` pin the export list; it imported no source, so it adds no coverage; no fault | — | — |
| `unit/chunker` (10 cases) | kept | coverage of `src/` (see above); the same rules are shown by the chunk usage tests | chunk-drops-last-word, chunk-exceeds-size-by-one, chunk-ignores-overlap, chunk-overlap-exceeds-option, chunk-sibling-heading-nests, chunk-ignores-paragraph-boundary, chunk-accepts-fractional-size, chunk-accepts-overlap-equal-to-size | chunk: all five; index: wrong count |
| `unit/filter` (7 cases) | kept | coverage; the frozen copy of the mandatory clauses is shown as "the caller changes the object later" | mandatory-accepts-empty-clause, mandatory-accepts-empty-filter, mandatory-filter-not-copied, filters-merged-not-concatenated, hits-not-rechecked, source-exposes-all-metadata, min-similarity-excludes-equal, passages-ties-not-ordered-by-id | filter: all three; retrieve: FR-R3, sourceKeys; tool: FR-R2, context |
| `unit/fingerprint` (3 cases) | kept | coverage; only check of the SHA-256 value and of key-order canonicalization (shown by usage as "the same metadata in another key order is unchanged") | fingerprint-ignores-embedding-model, fingerprint-ignores-metadata, fingerprint-keeps-crlf | index: FR-R5, metadata/options/model change |
| `unit/grounding` (7 cases) | kept | coverage; the malformed result shapes (passages not a list, ids not strings, error results) have no public seam short of an application tool named `search` | grounding-edited-result-not-unwrapped, grounding-accepts-any-tool-result, grounding-feedback-repeats-ids, grounding-default-feedback-omits-ids, grounding-default-tool-not-search, grounding-ignores-custom-feedback, grounding-lets-one-ungrounded-id-pass | cite: all four |
| `unit/indexing` (3 cases) | kept | coverage | fingerprint-ignores-metadata, index-drops-document-metadata, index-drops-heading-path, index-reembeds-unchanged-document, index-reports-unchanged-as-indexed, chunk-accepts-overlap-equal-to-size, index-wrong-error-code | index: FR-R5, metadata/options/model change, wrong count, emptied document |
| `unit/retriever` (7 cases) | kept | coverage | retriever-accepts-zero-top-k, hits-not-rechecked, mandatory-accepts-empty-filter, mandatory-function-result-unchecked, mandatory-function-without-context-not-config-error, filters-merged-not-concatenated, retriever-ignores-caller-filter, tool-drops-run-context, tool-ignores-model-filter, tool-ignores-name-option, tool-failure-wrong-code, tool-accepts-nested-filter, tool-default-name-not-search | retrieve: invalid options; filter: context; tool: all three |

`test/support/doubles.ts` stays for `unit/indexing` and `unit/retriever`; the usage tests do not use it: each writes its own adapters, as an application would.

## Baseline survivors

All five are caught now, by usage tests:

| Fault | Caught by |
|---|---|
| fingerprint-ignores-chunk-size | index: metadata, chunk options, model id change (re-chunked with size 100) |
| index-accepts-extra-embeddings | index: wrong embedding count (an embedder that returns one embedding too many) |
| index-ignores-signal | index: abort signal (an adapter that honours its signal) |
| retriever-accepts-infinite-min-similarity | retrieve: invalid options (`±Infinity`) |
| retriever-ignores-signal | retrieve: abort signal |

No catalogue entry looks wrong, and no defect was found in `src/`.

## Exclusions

None: all 18 exports of `@lugos/rag` are used by at least one usage test (`check-usage`: 18/18 used, 0 excluded, 0 missing).

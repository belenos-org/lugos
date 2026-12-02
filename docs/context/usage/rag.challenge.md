# Challenge: `@lugos/rag` usage suite

M10, task T4 (lugos-aj9.4). The challenger's attack on the suite of commits 8df8cbb and 7b69295 (branch `m10/rag`). It changes no test, no source and no registry: the writer answers once.

## Summary

| Check | Result |
|---|---|
| Catalogue replay (`bun scripts/faults.ts rag`, 54 faults) | 54 caught, 0 survived; the failing tests of every fault are exactly those of `rag.writer.json` |
| Baseline-caught faults now surviving (G-1, FR-USE4) | none |
| Every fault caught by at least one usage test | yes (54/54, from the replay's failing test names) |
| Challenger faults (12, below) | 2 caught, 10 survived (the whole suite, unit tests included) |
| `check-criteria` | M2 34/34, M3 28/28 covered: FR-R1 to FR-R5 and FR-G1 are carried by the usage tests |
| `check-usage` | `@lugos/rag .: 18/18 used, 0 excluded, 0 missing`; no relative or `src/` import in `test/usage/` |
| Node coverage (`scripts/ci-local.sh test-node`, exit 0) | 819 tests passed; `rag/src/domain` 100 % lines / 92.23 % branches, `rag/src/runtime` 100 % / 98.43 %: the thresholds hold |
| G-2 | no issue id (`lugos-…`) and no regression, contract or `denyNetwork` test among the deleted files; `denyNetwork` applies suite-wide through `test-setup.ts`, usage tests included |
| Registry counts | true: 6 acceptance + 38 unit before; 24 usage + 37 unit after; 18 exports; the "alone" column matches `rag.usage-only.json` exactly |
| README (FR-USE8) | links `test/usage/` |
| Glossary, vendor names | no bare *call* or *turn* misuse, no vendor or framework name in the usage tests, README or registry |

The writer's claims hold. What the suite lacks is the multi-request, multi-tenant use the guide is built around: several of the package's safety promises are only ever exercised once per retriever, per middleware or per indexing.

## Replay

`bun scripts/faults.ts rag --out <scratchpad>/rag.challenge-faults.json` in the pinned image: `54 fault(s): 54 caught, 0 survived`. Compared with `rag.baseline.json` (49 caught, 5 survived), no fault caught in the baseline survives, and the five baseline survivors (fingerprint-ignores-chunk-size, index-accepts-extra-embeddings, index-ignores-signal, retriever-accepts-infinite-min-similarity, retriever-ignores-signal) are caught. Compared with `rag.writer.json`, every fault fails the same set of tests. The tree was clean afterwards.

## Challenger faults

Planted with the runner by putting the catalogue below in `scripts/faults/rag.json`, then `git checkout scripts/faults/rag.json` (tree clean afterwards). Each breaks a promise of the README or of `docs/guides/rag.md` that a user meets through the public API.

| Fault | File | Guarantee | Outcome |
|---|---|---|---|
| `ch-retriever-queries-top-one` | `src/runtime/retriever.ts` | a retrieval returns up to topK passages: the vector port is asked for topK hits | survived |
| `ch-retriever-embeds-fixed-text` | `src/runtime/retriever.ts` | the query is what is embedded: passages are ranked by similarity to the question, and an out-of-corpus question abstains (guide, Failure cases) | survived |
| `ch-mandatory-function-remembered` | `src/runtime/retriever.ts` | a mandatory filter function is applied to each retrieval's own context: a retriever shared by two workspaces never serves one workspace's passages to the other | survived |
| `ch-grounding-reads-last-message-only` | `src/domain/grounding.ts` | any earlier search result of the run grounds a citation, not only the latest one | caught (4 tests) |
| `ch-grounding-remembers-other-runs` | `src/runtime/grounding.ts` | only passages retrieved in this run ground a citation: a passage retrieved in an earlier run of the same agent does not | survived |
| `ch-source-defaults-to-all-metadata` | `src/domain/filter.ts` | without sourceKeys a passage source is empty: no metadata reaches the model by default | survived |
| `ch-fence-closes-with-info-string` | `src/domain/chunker.ts` | a fence closes only on a line holding its marker alone; a line such as ```python inside the block is code, so the block is not split and a heading after it stays code | survived |
| `ch-heading-strips-hash-suffix` | `src/domain/chunker.ts` | a heading title keeps a trailing # that is not a closing sequence, such as "# C#" | survived |
| `ch-fingerprint-ignores-overlap` | `src/domain/document.ts` | a change of overlap changes the fingerprint, so the document is re-chunked | caught (2 tests) |
| `ch-tool-drops-signal` | `src/runtime/retriever.ts` | the run's abort signal reaches the embedder through the retrieval tool | survived |
| `ch-index-stops-after-unchanged` | `src/runtime/indexing.ts` | an unchanged document is skipped and the following documents are still indexed | survived |
| `ch-tool-refuses-null-filter-value` | `src/runtime/retriever.ts` | the model filter is one clause of scalar values, null included (README; input schema allows null) | survived |

`ch-grounding-reads-last-message-only` is caught by FR-G1 and the renamed-tool usage test (and by `unit/grounding`); `ch-fingerprint-ignores-overlap` by the "indexed draft … re-chunked" usage test (and `unit/fingerprint`). Every survivor also survives the unit tests.

## Findings

### C1 (blocking): a retriever shared by two workspaces is never tested

**Evidence.** `ch-mandatory-function-remembered` survives: a retriever that applies its mandatory filter function to the first context it sees, and reuses that filter for every later retrieval, serves workspace `a`'s passages to workspace `b`. That is the guide's own scenario (`docs/guides/rag.md`, lines 7 and 108: "a passage from another workspace can never reach the model") and the package's headline promise. Every usage test builds a fresh retriever per context: `restrict-retrieval-with-a-mandatory-filter.test.ts:113-131` retrieves once with `{ tenant: 'b' }`; `give-the-model-a-search-tool.test.ts:160-188` runs once with `{ tenant: 'a' }`.

**Expected change.** In the context test of `restrict-retrieval-with-a-mandatory-filter` (or the tool test), one retriever (one agent) retrieves for tenant `a`, then for tenant `b`, then for `a` again, and each sees only its own passages; the store records `[{ tenant: 'a' }]`, `[{ tenant: 'b' }]`, `[{ tenant: 'a' }]`.

### C2 (should-fix): grounding "in this run" is never tested across runs

**Evidence.** `ch-grounding-remembers-other-runs` survives: a guard that accumulates retrieved ids across runs lets run 2 cite a passage only run 1 retrieved. `cite-only-retrieved-passages.test.ts:141-155` builds a new `groundedCitations` and a new agent for each run, so the shape a user writes (one agent, one middleware, many runs) is never exercised.

**Expected change.** One agent with `groundedCitations` runs twice: the first run searches and cites `tides#0` (not guided), the second cites `tides#0` without searching and is guided.

### C3 (should-fix): the default "no metadata in source" is never shown

**Evidence.** `ch-source-defaults-to-all-metadata` survives: without `sourceKeys`, every metadata key (an `owner`, a `tenant`, a `secret`) reaches the model. The README promises "none by default", a privacy property. Every usage test that inspects `source` passes `sourceKeys` (`retrieve-passages.test.ts:48`, `:160`; `give-the-model-a-search-tool.test.ts:127`); the tests without `sourceKeys` check ids only, or use `toMatchObject`, which ignores extra keys.

**Expected change.** In `retrieve-passages`, a retriever without `sourceKeys` over hits with metadata returns passages whose `source` is `{}` (an exact `toEqual`).

### C4 (should-fix): no usage test shows that the question is what gets embedded, nor abstention on a real index

**Evidence.** `ch-retriever-embeds-fixed-text` survives: a retriever that embeds a constant instead of the query passes the whole suite. Every ranking and abstention test uses a store that ignores the query vector (`retrieve-passages.test.ts:22-31`), and every test over `memoryVectorPort` has one eligible passage. The guide's failure case "Which colour is the office cat?" abstaining at `minSimilarity: 0.2` (`docs/guides/rag.md`, Failure cases) has no usage test.

**Expected change.** In `retrieve-passages`, index two or three documents on different topics with `hashEmbedder` and `memoryVectorPort`; a question about one topic gets that document's passage first; an out-of-corpus question abstains under a `minSimilarity` the test calibrates.

### C5 (should-fix): `topK` is never seen to reach the vector store

**Evidence.** `ch-retriever-queries-top-one` survives: a retriever that asks the store for one hit returns at most one passage whatever `topK` says. The `topK` tests use a store that ignores `topK` (`retrieve-passages.test.ts:22-31`); the tests over `memoryVectorPort` (FR-R2, FR-G1) have a single eligible chunk, so one passage is all they can see.

**Expected change.** Over `memoryVectorPort` with several eligible chunks, `topK: 3` returns three passages, or a recording store shows `topK: 3` in its query.

### C6 (should-fix): indexing several documents at once, one unchanged and one changed, is never tested

**Evidence.** `ch-index-stops-after-unchanged` survives (`continue` becomes `break`): the first unchanged document silently stops the indexing of all later ones. Every `indexDocuments` usage test that re-indexes passes a single document (`index-documents.test.ts:54`, `:95-107`, `:204`), although the README's minimal example and the guide index several, and the README promises "`{ indexed, unchanged }`" in input order.

**Expected change.** In FR-R5 or the draft test, re-index `[unchanged, changed, new]` and expect `{ indexed: ['changed', 'new'], unchanged: ['unchanged'] }`.

### C7 (should-fix): the model's filter with a `null` value is never sent

**Evidence.** `ch-tool-refuses-null-filter-value` survives: the tool refusing `{"filter":{"lang":null}}` as `input_invalid` passes the suite. The README says "one clause of scalar values", the tool's own input schema lists `'null'`, and FR-R1's oracle uses `null` values for caller filters but never through the tool. The input-error loop (`give-the-model-a-search-tool.test.ts:111-124`) lists only refused inputs.

**Expected change.** Add one accepted input with a `null` value (and, for symmetry, a number and a boolean) to the tool test, checking the store receives it after the mandatory clause.

### C8 (nit): two CommonMark edge cases of the chunker are open

**Evidence.** `ch-fence-closes-with-info-string` (a line such as `` ```python `` inside a ```` ``` ```` block closes it, so a following `# comment` becomes a heading and splits the code) and `ch-heading-strips-hash-suffix` (`# C#` gives the title `C`) survive. `chunk-a-markdown-document.test.ts:84-88` checks a fence closed by a shorter run and by the other character, not by a line with an info string.

**Expected change.** Add `` ```python `` inside the fence of the existing fence example, and a heading such as `## C#` to the heading example. Low priority: no user complaint, but both are cheap lines in tests that already exist.

### C9 (nit): the retrieval tool's abort path is untested

**Evidence.** `ch-tool-drops-signal` survives: the tool does not pass the run's signal to the retriever. The retriever's own signal test (`retrieve-passages.test.ts:125-147`) covers direct use only. The rag README and guide do not promise this explicitly, which is why it is a nit; the core's abort semantics imply it.

**Expected change.** Optional: one run aborted while the tool's embedder waits, showing the embedder received an aborted signal. Or record in the registry that it belongs to core's suite.

### C10 (nit): commit 8df8cbb does not say it deletes four test files

**Evidence.** `git show --stat 8df8cbb` deletes `test/acceptance/{grounding,indexing,retrieval}.test.ts` and `test/unit/entry-point.test.ts` (581 lines); its message speaks only of the six new files. The next commit (7b69295) explains the deletions.

**Expected change.** None to history (rewriting needs the maintainer's yes, and the explanation exists one commit later). In later packages, state deletions in the commit that makes them.

### C11 (nit): the registry contradicts itself on key-order canonicalization

**Evidence.** `docs/context/usage/rag.md:22` says dropping `unit/fingerprint` "loses the only checks … of the key-order canonicalization"; line 90 and `index-documents.test.ts:99-103` show the usage test checks it ("the same metadata in another key order is the same document"). Only the exact SHA-256 value is checked by `unit/fingerprint` alone.

**Expected change.** Correct line 22 to name the SHA-256 value only (the coverage reason stands on its own).

### C12 (nit): one assertion checks the test's own construction

**Evidence.** `index-documents.test.ts:73-74`: `const ids = contents.map((_, position) => \`cafe#${position}\`)` then `expect(ids[0]).toBe('cafe#0')`, which cannot fail. The ids are already checked through `written` on line 75.

**Expected change.** Delete line 74, or write the expected ids as literals (`['cafe#0', 'cafe#1', …]`) so a newcomer reads the id format directly.

## Newcomer reading

The six files read as complete programs, each with a task comment and a guide link; imports are `@lugos/*` entry points and `vitest` only; titles are Given/When/Then. Adapters are written in the file, as an application would. Two remarks besides the findings: the FR-G1 test (`cite-only-retrieved-passages.test.ts:130-208`) runs five scenarios in one test and shares a `shown` array across them (`expect(shown).toEqual(['a1', 'a2', 'a2'])` mixes three runs), which is hard to copy from; and the main task "answer a question from my documents" (index, then an agent with the search tool and the guard, end to end) is spread over four files: the guide's complete program has no single usage test (the README block runs in `examples/readme-blocks.test.ts`, which the fault runner does not run).

## Challenger catalogue

```json
[
  {
    "id": "ch-retriever-queries-top-one",
    "file": "packages/rag/src/runtime/retriever.ts",
    "find": "const hits = await vectors.query({ vector, topK, filter: clauses })",
    "replace": "const hits = await vectors.query({ vector, topK: 1, filter: clauses })",
    "guarantee": "a retrieval returns up to topK passages: the vector port is asked for topK hits"
  },
  {
    "id": "ch-retriever-embeds-fixed-text",
    "file": "packages/rag/src/runtime/retriever.ts",
    "find": "const request = { values: [query], ",
    "replace": "const request = { values: ['search'], ",
    "guarantee": "the query is what is embedded: passages are ranked by similarity to the question, and an out-of-corpus question abstains (guide, Failure cases)"
  },
  {
    "id": "ch-mandatory-function-remembered",
    "file": "packages/rag/src/runtime/retriever.ts",
    "find": "    mandatory = (context) => {\n      if (context === undefined) {\n        throw new LugosConfigError('the mandatory filter function needs the run context')\n      }\n      return checkMandatory(mandatoryFilter(context))",
    "replace": "    let remembered: Filter | undefined\n    mandatory = (context) => {\n      if (context === undefined) {\n        throw new LugosConfigError('the mandatory filter function needs the run context')\n      }\n      remembered ??= checkMandatory(mandatoryFilter(context))\n      return remembered",
    "guarantee": "a mandatory filter function is applied to each retrieval's own context: a retriever shared by two workspaces never serves one workspace's passages to the other"
  },
  {
    "id": "ch-grounding-reads-last-message-only",
    "file": "packages/rag/src/domain/grounding.ts",
    "find": "  for (const message of messages) {",
    "replace": "  for (const message of messages.slice(-1)) {",
    "guarantee": "any earlier search result of the run grounds a citation, not only the latest one"
  },
  {
    "id": "ch-grounding-remembers-other-runs",
    "file": "packages/rag/src/runtime/grounding.ts",
    "find": "  return {\n    afterModel(ctx, reply) {\n      const ids = ungrounded(cited(reply), retrievedIds(ctx.messages, tool))",
    "replace": "  const seen = new Set<string>()\n  return {\n    afterModel(ctx, reply) {\n      for (const id of retrievedIds(ctx.messages, tool)) seen.add(id)\n      const ids = ungrounded(cited(reply), seen)",
    "guarantee": "only passages retrieved in this run ground a citation: a passage retrieved in an earlier run of the same agent does not"
  },
  {
    "id": "ch-source-defaults-to-all-metadata",
    "file": "packages/rag/src/domain/filter.ts",
    "find": "sourceKeys.flatMap((key) => {",
    "replace": "(sourceKeys.length === 0 ? Object.keys(metadata) : sourceKeys).flatMap((key) => {",
    "guarantee": "without sourceKeys a passage source is empty: no metadata reaches the model by default"
  },
  {
    "id": "ch-fence-closes-with-info-string",
    "file": "packages/rag/src/domain/chunker.ts",
    "find": "        close.length >= fence.marker.length &&\n        line.trim() === close",
    "replace": "        close.length >= fence.marker.length",
    "guarantee": "a fence closes only on a line holding its marker alone; a line such as ```python inside the block is code, so the block is not split and a heading after it stays code"
  },
  {
    "id": "ch-heading-strips-hash-suffix",
    "file": "packages/rag/src/domain/chunker.ts",
    "find": "(?:[ \\t]+#+)?[ \\t]*$/",
    "replace": "(?:[ \\t]*#+)?[ \\t]*$/",
    "guarantee": "a heading title keeps a trailing # that is not a closing sequence, such as \"# C#\""
  },
  {
    "id": "ch-fingerprint-ignores-overlap",
    "file": "packages/rag/src/domain/document.ts",
    "find": "    chunking.overlap,\n",
    "replace": "",
    "guarantee": "a change of overlap changes the fingerprint, so the document is re-chunked"
  },
  {
    "id": "ch-tool-drops-signal",
    "file": "packages/rag/src/runtime/retriever.ts",
    "find": "{ filter: extra, context, signal }",
    "replace": "{ filter: extra, context }",
    "guarantee": "the run's abort signal reaches the embedder through the retrieval tool"
  },
  {
    "id": "ch-index-stops-after-unchanged",
    "file": "packages/rag/src/runtime/indexing.ts",
    "find": "      unchanged.push(documentId)\n      continue\n",
    "replace": "      unchanged.push(documentId)\n      break\n",
    "guarantee": "an unchanged document is skipped and the following documents are still indexed"
  },
  {
    "id": "ch-tool-refuses-null-filter-value",
    "file": "packages/rag/src/runtime/retriever.ts",
    "find": "(entry) => entry === null || ['string', 'number', 'boolean'].includes(typeof entry)",
    "replace": "(entry) => ['string', 'number', 'boolean'].includes(typeof entry)",
    "guarantee": "the model filter is one clause of scalar values, null included (README; input schema allows null)"
  }
]
```

## Answer

The writer's single round (T4), in commit b869223 (tests) and the commit that adds this section (registry and reports). Main was merged first (7192c52), so the usage tests now count toward the Node coverage of `src/`; the unit tests and the support module are deleted. Final suite: 29 usage tests, 0 internal tests. Catalogue: 54 / 54 caught ([rag.writer.json](rag.writer.json)); challenger catalogue: 12 / 12 caught ([rag-challenger.writer.json](rag-challenger.writer.json)). Coverage of `packages/rag/src` from the usage tests alone: 100 % of lines, 94.61 % of branches.

| Finding | Answer |
|---|---|
| C1 (blocking) | Fixed. `restrict-retrieval-with-a-mandatory-filter`: one retriever serves tenants a, b, a; each gets only its passages and the store records `[{ tenant: 'a' }]`, `[{ tenant: 'b' }]`, `[{ tenant: 'a' }]`. `give-the-model-a-search-tool`: one agent runs for tenant a, then b. ch-mandatory-function-remembered is caught by both. |
| C2 | Fixed. `cite-only-retrieved-passages`: "one agent with the guard that serves two runs"; the second run's citation of a passage only the first run retrieved is guided. Catches ch-grounding-remembers-other-runs. |
| C3 | Fixed. `retrieve-passages`: "three indexed articles", a retriever without `sourceKeys` returns `source: {}` (exact `toEqual`). Catches ch-source-defaults-to-all-metadata. |
| C4 | Fixed. Same test: three articles in `memoryVectorPort` with `hashEmbedder`; the question about tides ranks `tides#0` first, and with `minSimilarity: 0.35` (calibrated: the office-cat question scores 0.27) only it passes and the out-of-corpus question abstains. Catches ch-retriever-embeds-fixed-text. |
| C5 | Fixed. Same test: `topK: 3` over three eligible chunks returns three passages. Catches ch-retriever-queries-top-one. |
| C6 | Fixed. `index-documents`: a corpus re-indexed as `[faq unchanged, hours edited, menu new]` reports `{ indexed: ['hours', 'menu'], unchanged: ['faq'] }`. Catches ch-index-stops-after-unchanged. |
| C7 | Fixed. `give-the-model-a-search-tool`: tenant b's run sends `{ lang: null, stars: 5, public: true }`; the store receives it after `{ tenant: 'b' }`. Catches ch-tool-refuses-null-filter-value. |
| C8 (nit) | Fixed. `chunk-a-markdown-document`: a "```python" line inside a fence stays code, and `## C#` keeps its `#`. Catches both chunker faults. |
| C9 (nit) | Fixed. `give-the-model-a-search-tool`: a run aborted while the tool's embedder runs; the embedder sees `signal.aborted` and the run ends `aborted`. Catches ch-tool-drops-signal. |
| C10 (nit) | Accepted, no change: history is not rewritten. This round's commit message names the files it deletes. |
| C11 (nit) | Fixed by the deletion: the registry no longer claims a coverage reason for `unit/fingerprint`, and names the SHA-256 value as the only thing it alone checked (not a public guarantee). |
| C12 (nit) | Fixed. The FR-R5 test writes the ids as literals, `['cafe#0', 'cafe#1', 'cafe#2', 'cafe#3']`, and checks the chunk count against them. |
| Newcomer: shared `shown` array in FR-G1 | Kept: the array shows, across the five runs, which answers reached the user; each run's own tool calls are also asserted through `ran`. |
| Newcomer: no single end-to-end usage test | Not added: the guide's complete program is a `ts runnable` block run by `examples/readme-blocks.test.ts`, and each of its steps has a usage test; one more file would duplicate them. The fault runner not running README blocks is a coordinator matter (open item). |

Open items for the coordinator: none in `src/`. The fault runner does not run `ts runnable` blocks of guides and READMEs, so a guide example is never red proof of a fault.


# @lugos/rag

> **Status: pre-alpha. Version 0.9.0 is on npm; this repository's code is ahead of it.** Milestone M2: retrieval, chunking and indexing. Milestone M3: the grounding guard.

**Guide:** [Answering from your documents](https://github.com/belenos-org/lugos/blob/main/docs/guides/rag.md), a task-oriented walk-through with a complete program.

**Usage tests:** [`test/usage/`](https://github.com/belenos-org/lugos/tree/main/typescript/packages/rag/test/usage), one small offline program per user task (chunk, index, retrieve, filter, search tool, grounded citations), to copy from.

## Purpose

`@lugos/rag` retrieves passages that satisfy a mandatory filter nothing can bypass, returns them in a shape the model can cite, and abstains when nothing is relevant enough. It also chunks Markdown and indexes documents, skipping the ones that did not change.

- **Mandatory filter.** A retriever always applies its mandatory filter. The query sent to the `VectorPort` is the mandatory clauses followed by the caller's or the model's clauses: filters are concatenated, never merged, so a key the model sets cannot replace a mandatory one, and conflicting values return nothing. Every hit is checked against the filter again, so even an adapter that ignores filters cannot leak a passage. An empty mandatory filter, or an empty clause, throws `LugosConfigError`. The retriever keeps a frozen copy of a fixed mandatory filter, so a later change to the caller's object does not reach it.
- **Abstention.** Passages are the hits at or above `minSimilarity`, by similarity descending (equal similarities by `id`), at most `topK`. When none remains, the result is `{ abstain: true, passages: [] }`.
- **Grounding guard.** `groundedCitations` is a middleware that discards a reply citing a passage id that no earlier result of the retrieval tool returned in this run, and guides the model with feedback naming those ids. Chunk ids are guessable and the mandatory filter guards retrieval, not the model's output: the guard keeps a model from citing a passage it never saw.
- **Fingerprints.** A document is re-embedded only when its fingerprint changes: the SHA-256 of its text (NFC, LF line endings), its metadata, the chunk options and the embedding model id. A changed document is chunked, embedded whole and replaced atomically.

## Install

Version 0.9.0 is on npm:

```sh
bun add @lugos/rag
```

## Minimal example

An agent that answers from published articles only, run offline with the deterministic embedder, the in-memory vector port and a scripted model from `@lugos/testing`:

```ts runnable
import { defineAgent } from '@lugos/core'
import { indexDocuments, retrievalTool, retriever } from '@lugos/rag'
import { fakeModel, hashEmbedder, memoryVectorPort } from '@lugos/testing'

const embedder = hashEmbedder({ dimensions: 64 })
const vectors = memoryVectorPort()

await indexDocuments({
  embedder,
  vectors,
  chunking: { size: 800, overlap: 100 },
  documents: [
    { documentId: 'tides', text: '# Tides\n\nTides follow the Moon.', metadata: { status: 'published', title: 'Tides' } },
    { documentId: 'storms', text: '# Storms\n\nA draft about storms.', metadata: { status: 'draft', title: 'Storms' } },
  ],
})

const search = retrievalTool(
  retriever({
    embedder,
    vectors,
    mandatoryFilter: [{ status: 'published' }],
    topK: 3,
    minSimilarity: 0.2, // calibrate it for your embedding model
    sourceKeys: ['title'],
  }),
)

const agent = defineAgent({
  name: 'reader',
  model: fakeModel([
    [
      { type: 'tool-call', callId: 'call-1', name: 'search', input: JSON.stringify({ query: 'What drives the tides?' }) },
      { type: 'finish', finishReason: { unified: 'tool-calls' }, usage: { inputTokens: 20, outputTokens: 5 } },
    ],
    [
      { type: 'text-delta', delta: 'The Moon [tides#0].' },
      { type: 'finish', finishReason: { unified: 'stop' }, usage: { inputTokens: 40, outputTokens: 8 } },
    ],
  ]),
  tools: [search],
  budget: { maxSteps: 4 },
})

for await (const event of agent.run('What drives the tides?')) {
  if (event.type === 'tool.result') console.log(event.result.output)
}
// { abstain: false, passages: [{ id: 'tides#0', documentId: 'tides', content: 'Tides follow the Moon.', similarity: …, source: { title: 'Tides' } }] }
```

## API surface

| Export | What it does |
|---|---|
| `retriever({ embedder, vectors, mandatoryFilter, topK, minSimilarity?, sourceKeys? })` | Returns a `Retriever` whose `retrieve(query, { filter?, context?, signal? })` resolves to a `Retrieval` `{ abstain, passages }`. `mandatoryFilter` is a `Filter` or a function of the run's `context`; `sourceKeys` lists the metadata keys copied to each passage's `source` (none by default). Throws `LugosConfigError` for an empty mandatory filter or clause, a `topK` that is not a positive integer or a `minSimilarity` that is not finite; `retrieve` rejects with it when a mandatory filter function has no `context` or returns an empty filter. |
| `retrievalTool(retriever, { name?, description? })` | The retriever as a `read` tool, named `search` by default. The model sends `{ query, filter? }`, where `filter` is one clause of scalar values added after the mandatory ones. The result is the citation shape `{ abstain, passages }`. A mandatory filter function that fails gives a `tool_failed` tool error and retrieves nothing. |
| `groundedCitations({ cited, tool?, feedback? })` | Returns a `Middleware` whose `afterModel` hook reads the reply's cited passage ids through the caller's `cited(reply)` and the passage ids that results of `tool` (default `search`) returned in this run's `tool` parts, unwrapping edited results. A cited id that was not retrieved gives `guide`, with `feedback(ids)` or a default message naming the distinct ungrounded ids: the reply and its tool calls are discarded and the model tries again within `maxSteps`. A citation in the same reply as its search is not grounded yet; a result without the citation shape, such as a truncated one, retrieves nothing. Which reply means abstaining stays the application's rule. |
| `chunkMarkdown(markdown, { size, overlap })` | Cuts Markdown into `Chunk`s `{ content, headingPath }`: sections start at ATX headings outside fenced code and are cut on paragraph, line and word boundaries to at most `size` code points. Consecutive chunks of a section overlap by at most `overlap` code points, on a word boundary. Fenced code is never split; a fenced block or a word longer than `size` is one chunk on its own. Deterministic. Throws `LugosConfigError` unless `size` is a positive integer and `overlap` an integer in [0, `size`). |
| `indexDocuments({ embedder, vectors, chunking, documents, signal? })` | Indexes `SourceDocument`s `{ documentId, text, metadata? }` and resolves to `{ indexed, unchanged }`. An unchanged fingerprint makes no embedding call and no write; a changed document is replaced atomically with chunk ids `${documentId}#${index}` and metadata `{ ...metadata, headingPath }`. Rejects with `LugosError` `embedding_invalid` when the embedder returns a wrong number of embeddings. |

`ListableVectorPort` is a `VectorPort` with `listDocuments({ limit, cursor? })`, which answers a page `{ items: { documentId, fingerprint }[], cursor? }`, so that an application finds every document its store holds, to erase or re-index them. `limit` is an integer from 1 to 1,000, another value is refused with `config_invalid`; the cursor is opaque and absent on the last page; every document present for the whole paging is listed once, one deleted between two pages is not listed and does not fail the paging, and the order is stable for unchanged documents. It is an extension type, not part of the core `VectorPort`: `listableVectorPortContract` from `@lugos/testing/contracts` checks an adapter, and `memoryVectorPort` implements it.

Types: `GroundedCitationsOptions`, `ListableVectorPort`, `Retriever`, `RetrieverOptions`, `RetrieveOptions`, `MandatoryFilter`, `Retrieval`, `Passage` (`{ id, documentId, content, similarity, source }`), `RetrievalInput`, `Chunk`, `ChunkOptions`, `SourceDocument`, `IndexOptions`, `IndexReport`. `Filter`, `FilterClause`, `matchesFilter`, `VectorPort` and `EmbeddingPort` come from `@lugos/core`.

Retrieved passages travel to the model in `tool` parts only, as untrusted content. Embedding calls made by retrieval and indexing are not charged to a run's budget.

## Non-goals

- No vector store: the caller passes a `VectorPort` adapter, which `vectorPortContract` from `@lugos/testing/contracts` checks.
- No default similarity threshold: it depends on the embedding model and is calibrated by the caller on out-of-corpus questions.
- No re-embedding of changed chunks only, no plain-text or token-based chunker, no reranking or hybrid search.
- No default provider, no network call of its own and no telemetry.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.

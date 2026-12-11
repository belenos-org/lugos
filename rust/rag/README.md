# lugos-rag

> **Status: pre-alpha. Version 0.1.1 is on crates.io; this repository's code is ahead of it (the images, files and tool content of milestone M21 are not released yet).** The Rust implementation of `@lugos/rag` (milestone M15, wave 2).

## Purpose

`lugos-rag` retrieves passages that satisfy a mandatory filter nothing can bypass, returns them in a shape the model can cite, and abstains when nothing is relevant enough. It also chunks Markdown and indexes documents, skipping the ones that did not change.

- **Mandatory filter.** A retriever always applies its mandatory filter. The query sent to the `VectorPort` is the mandatory clauses followed by the caller's or the model's clauses: filters are concatenated, never merged, so a key the model sets cannot replace a mandatory one. Every hit is checked against the filter again, so even an adapter that ignores filters cannot leak a passage. An empty mandatory filter, or an empty clause, is a `config_invalid` error. A computed filter (`MandatoryFilter::computed`) reads each retrieval's context.
- **Abstention.** Passages are the hits by similarity descending (equal similarities by `id`), at most `top_k`, then those at or above `min_similarity`. When none remains, the result is `{ "abstain": true, "passages": [] }`.
- **Search tool.** `retrieval_tool` gives the retriever to the model as a `read` tool; a failing retrieval reaches the model as a tool error.
- **Grounding guard.** `grounded_citations` is a middleware that discards a reply citing a passage id that no earlier result of the retrieval tool returned in this run, and guides the model with feedback naming those ids.
- **Fingerprints.** A document is embedded again only when its fingerprint changes: the SHA-256 of its text (NFC, LF line endings), its metadata, the chunk options and the embedding model id. A changed document is chunked, embedded whole and replaced atomically.

## Install

On crates.io: `cargo add lugos-rag`. The lugos crates are versioned together: take the same version of each.

## Example

Index two articles with the deterministic embedder and the in-memory vector port of `lugos-testing`, then retrieve from the published one only:

```rust
use futures::executor::block_on;
use lugos_core::{EmbeddingPort, VectorPort};
use lugos_rag::{
    ChunkOptions, IndexOptions, MandatoryFilter, RetrieveOptions, RetrieverOptions,
    SourceDocument, index_documents, retriever,
};
use lugos_testing::{hash_embedder, memory_vector_port};
use serde_json::json;
use std::sync::Arc;

let embedder: Arc<dyn EmbeddingPort> = Arc::new(hash_embedder(64)?);
let vectors: Arc<dyn VectorPort> = Arc::new(memory_vector_port());
let mut indexing = IndexOptions::new(embedder.clone(), vectors.clone(), ChunkOptions { size: 800, overlap: 100 });
for (id, text, status) in [
    ("tides", "# Tides\n\nTides follow the Moon.", "published"),
    ("storms", "# Storms\n\nA draft about storms.", "draft"),
] {
    let mut document = SourceDocument::new(id, text);
    document.metadata.insert("status".to_owned(), json!(status));
    indexing.documents.push(document);
}
block_on(index_documents(indexing))?;

let mut published = serde_json::Map::new();
published.insert("status".to_owned(), json!("published"));
let search = retriever(RetrieverOptions::<()>::new(embedder, vectors, MandatoryFilter::Fixed(vec![published]), 3))?;
let retrieval = block_on(search.retrieve("What drives the tides?", RetrieveOptions::default()))?;
assert!(!retrieval.abstain);
assert!(retrieval.passages.iter().all(|passage| passage.document_id == "tides"));
# Ok::<(), lugos_core::BoxError>(())
```

## API surface

The whole surface, one line per item, is [`rust/api/rag.txt`](../api/rag.txt). In short:

| Item | What it is |
|---|---|
| `chunk_markdown(markdown, ChunkOptions)` | The `Chunk`s of a document, in order; sizes count Unicode code points and a fenced block is never split |
| `index_documents(IndexOptions)` | Indexes each `SourceDocument` unless its fingerprint is unchanged, and returns an `IndexReport` (`indexed`, `unchanged`) |
| `ListableVectorPort` | A `VectorPort` with `list_documents(DocumentListQuery)`, which answers a `DocumentPage` of `ListedDocument`s (id and fingerprint) and a cursor unless it is the last page, so that an application finds every document to erase or re-index; `limit` is from 1 to 1,000. `lugos-testing` declares the same trait (`ListableVectorPortShape`, same JSON forms) and checks an adapter that implements both with `listable_vector_port_contract` |
| `retriever(RetrieverOptions)` | A `Retriever`, whose `retrieve(query, RetrieveOptions)` gives a `Retrieval` of `Passage`s, under a `MandatoryFilter` (`Fixed` or `computed` from the run's context) |
| `retrieval_tool(retriever, RetrievalToolOptions)` | The retriever as a `read` tool (`RetrievalTool`) whose input is a `RetrievalInput` and whose result is the citation shape `{ "abstain", "passages" }` |
| `grounded_citations(GroundedCitationsOptions)` | The grounding guard, a `Middleware` that guides the model when its `CitedFn` names an id no earlier result of the retrieval tool returned in this run; a `FeedbackFn` words the guidance |

## Non-goals

- No vector store, no embedding model and no default endpoint: the caller passes a `VectorPort` and an `EmbeddingPort` (`lugos-testing` has offline ones for tests).
- No re-ranking, query rewriting or hybrid search: lugos provides the mechanisms, the application its policies.
- No rule about which reply means abstaining: the grounding guard checks citations only.

## Licence

CeCILL-C, as the rest of lugos: [`LICENSE`](LICENSE) (English) and [`LICENSE.fr`](LICENSE.fr) (French).

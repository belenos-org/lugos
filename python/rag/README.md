# lugos-rag (Python)

> **Status: pre-alpha.** Milestone M15, wave 2. The Python implementation of [`@lugos/rag`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/rag/README.md): retrieval behind a mandatory filter, abstention, grounded citations, Markdown chunking and indexing that skips unchanged documents.

**Usage tests:** [python/rag/tests/usage/](https://github.com/belenos-org/lugos/tree/main/python/rag/tests/usage), one complete offline program per task (chunk a Markdown document, index documents, retrieve passages, restrict retrieval with a mandatory filter, give the model a search tool, cite only retrieved passages).

## Purpose

Retrieves passages that satisfy a mandatory filter nothing can bypass, returns them in a shape the model can cite, and abstains when nothing is relevant enough. It also chunks Markdown and indexes documents, skipping the ones that did not change.

- **Mandatory filter.** A retriever always applies its mandatory filter. The query sent to the `VectorPort` is the mandatory clauses followed by the caller's or the model's: filters are concatenated, never merged, so a key the model sets cannot replace a mandatory one. Every hit is checked against the filter again, so even an adapter that ignores filters cannot leak a passage. An empty mandatory filter, or an empty clause, raises `LugosConfigError`; the retriever keeps a read-only copy of a fixed mandatory filter.
- **Abstention.** Passages are the hits at or above `min_similarity`, by similarity descending (equal similarities by `id`), at most `top_k`. When none remains, the result is `Retrieval(abstain=True, passages=())`.
- **Grounding guard.** `grounded_citations` is a middleware that discards a reply citing a passage id that no earlier result of the retrieval tool returned in this run, and guides the model with feedback naming those ids.
- **Fingerprints.** A document is re-embedded only when its fingerprint changes: the SHA-256 of its text (NFC, LF line endings), its metadata, the chunk options and the embedding model id, written as the reference writes it, so a store indexed by one language is up to date for the others.

## Install

```sh
pip install lugos-rag lugos-core
```

It needs Python 3.11 or later, and no dependency other than `lugos-core`.

## Example

An agent that answers from published articles only, run offline with the deterministic embedder, the in-memory vector port and a scripted model from `lugos-testing`:

```python runnable
import asyncio
import json

from lugos.core import (
    Budget,
    FinishPart,
    FinishReason,
    TextDeltaPart,
    ToolCall,
    ToolResultReported,
    define_agent,
)
from lugos.rag import ChunkOptions, SourceDocument, index_documents, retrieval_tool, retriever
from lugos.testing import fake_model, hash_embedder, memory_vector_port

embedder = hash_embedder(64)
vectors = memory_vector_port()


async def main():
    await index_documents(
        embedder=embedder,
        vectors=vectors,
        chunking=ChunkOptions(size=800, overlap=100),
        documents=[
            SourceDocument(
                document_id="tides",
                text="# Tides\n\nTides follow the Moon.",
                metadata={"status": "published", "title": "Tides"},
            ),
            SourceDocument(
                document_id="storms",
                text="# Storms\n\nA draft about storms.",
                metadata={"status": "draft", "title": "Storms"},
            ),
        ],
    )
    search = retrieval_tool(
        retriever(
            embedder=embedder,
            vectors=vectors,
            mandatory_filter=[{"status": "published"}],
            top_k=3,
            min_similarity=0.2,  # calibrate it for your embedding model
            source_keys=["title"],
        )
    )
    query = json.dumps({"query": "What drives the tides?"})
    agent = define_agent(
        name="reader",
        model=fake_model(
            [
                [
                    ToolCall(call_id="call-1", name="search", input=query),
                    FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                ],
                [
                    TextDeltaPart(delta="The Moon [tides#0]."),
                    FinishPart(finish_reason=FinishReason(unified="stop")),
                ],
            ]
        ),
        tools=[search],
        budget=Budget(max_steps=4),
    )
    return [
        event.result.output
        async for event in agent.run("What drives the tides?")
        if isinstance(event, ToolResultReported)
    ]


[output] = asyncio.run(main())
assert isinstance(output, dict) and output["abstain"] is False
assert [passage["id"] for passage in output["passages"]] == ["tides#0"]
assert output["passages"][0]["source"] == {"title": "Tides"}
```

## API surface

Everything public is listed in `lugos.rag.__all__`; the snapshot is [python/api/rag.pyi](https://github.com/belenos-org/lugos/blob/main/python/api/rag.pyi). Options are keyword arguments where the reference takes an options object.

- `chunk_markdown(markdown, options)`: the `Chunk`s (`content`, `heading_path`) of a document, in order. `ChunkOptions(size, overlap)` count Unicode code points; sections start at ATX headings outside fenced code, cuts fall on paragraph, line, then word boundaries, and a fenced block is never split.
- `index_documents(*, embedder, vectors, chunking, documents, signal=None)`: indexes each `SourceDocument` (`document_id`, `text`, `metadata`) unless its fingerprint is unchanged, and returns an `IndexReport` (`indexed`, `unchanged`). Chunk ids are `<document_id>#<index>`; each chunk carries the document's metadata and its `headingPath`. A wrong embedding count raises `LugosError` `embedding_invalid`.
- `ListableVectorPort`: a `VectorPort` with `list_documents(limit, cursor=None)`, which returns a `DocumentPage` (`items`, a `ListedDocument` per document with its `document_id` and `fingerprint`, and `cursor` unless it is the last page), so that an application finds every document its store holds, to erase or re-index them. `limit` is an integer from 1 to 1,000, another value raises `LugosConfigError` before any read. `lugos.testing` declares the same protocol (`ListableVectorPortShape`) and checks an adapter with `listable_vector_port_contract`.
- `retriever(*, embedder, vectors, mandatory_filter, top_k, min_similarity=None, source_keys=())`: a `Retriever`, whose `retrieve(query, *, filter=(), context=None, signal=None)` returns a `Retrieval` of `Passage`s (`id`, `document_id`, `content`, `similarity`, `source`). A `MandatoryFilter` is a `Filter` or a function of the run's context that returns one; it receives the context as an `object`, as a tool does, and narrows it itself.
- `retrieval_tool(retriever, *, name="search", description=...)`: the retriever as a `read` tool whose input is a `RetrievalInput` (`query`, an optional `filter` clause of scalar values) and whose result is the citation shape `{ "abstain", "passages" }`. A mandatory filter that fails gives a `tool_failed` tool error, an invalid input `input_invalid`.
- `grounded_citations(*, cited, tool="search", feedback=None)`: the grounding guard, a `Middleware` whose `after_model` hook guides the model when `cited(reply)` names an id no earlier result of `tool` returned in this run.

## Non-goals

- No vector store, no embedding model and no default endpoint: the caller passes a `VectorPort` and an `EmbeddingPort` (`lugos-testing` has offline ones for tests).
- No re-ranking, query rewriting or hybrid search: lugos provides the mechanisms, the application its policies.
- No rule about which reply means abstaining: the grounding guard checks citations only.

## Licence

CeCILL-C, as the rest of lugos ([LICENSE](https://github.com/belenos-org/lugos/blob/main/python/rag/LICENSE), [LICENSE.fr](https://github.com/belenos-org/lugos/blob/main/python/rag/LICENSE.fr)).

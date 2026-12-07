# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# lugos.rag: the declarations of __all__, from pyright --createstub (FR-LANG16).

# Chunk (lugos.rag._domain.chunker)
@dataclass(frozen=True, slots=True, kw_only=True)
class Chunk:
    """A piece of a document, with the titles of the headings it sits under, outermost first."""
    content: str
    heading_path: tuple[str, ...]
    ...

# ChunkOptions (lugos.rag._domain.chunker)
@dataclass(frozen=True, slots=True, kw_only=True)
class ChunkOptions:
    """Sizes in Unicode code points; `overlap` is below `size`."""
    size: int
    overlap: int
    ...

# DocumentPage (lugos.rag._runtime.indexing)
class DocumentPage(TypedDict):
    """One page of `list_documents`, and the cursor of the next page unless it is the last."""
    items: Sequence[ListedDocument]
    cursor: NotRequired[str]
    ...

# IndexReport (lugos.rag._runtime.indexing)
@dataclass(frozen=True, slots=True, kw_only=True)
class IndexReport:
    """The ids of the documents that were indexed and of those left unchanged, in input order."""
    indexed: tuple[str, ...]
    unchanged: tuple[str, ...]
    ...

# ListableVectorPort (lugos.rag._runtime.indexing)
class ListableVectorPort(VectorPort, Protocol):
    """A `VectorPort` that also lists its documents (ADR 0020, section 7).

    So an application finds every document to erase or re-index. `limit` is an integer from 1 to
    1,000, another value raises `LugosConfigError` before any read; the cursor is opaque; the last
    page has none. Every document present for the whole paging is listed exactly once, one deleted
    between two pages is not listed and does not fail the paging, and the order is stable for
    unchanged documents. `listable_vector_port_contract` of `lugos.testing` checks an adapter.
    """
    async def list_documents(self, limit: int, cursor: str | None = ...) -> DocumentPage:
        """Return at most `limit` documents after `cursor`, with their fingerprints."""
        ...

# ListedDocument (lugos.rag._runtime.indexing)
class ListedDocument(TypedDict):
    """One listed document: its id and the fingerprint it was last stored with."""
    document_id: str
    fingerprint: str
    ...

# MandatoryFilter (lugos.rag._runtime.retriever)
MandatoryFilter: TypeAlias = Filter | Callable[[object], Filter]

# Passage (lugos.rag._domain.filter)
@dataclass(frozen=True, slots=True, kw_only=True)
class Passage:
    """A retrieved passage: the citation shape that scorers read from tool results."""
    id: str
    document_id: str
    content: str
    similarity: float
    source: Mapping[str, JsonValue]
    ...

# Retrieval (lugos.rag._domain.filter)
@dataclass(frozen=True, slots=True, kw_only=True)
class Retrieval:
    """The result of retrieval: it abstains exactly when no passage remains."""
    abstain: bool
    passages: tuple[Passage, ...]
    ...

# RetrievalInput (lugos.rag._runtime.retriever)
@dataclass(frozen=True, slots=True, kw_only=True)
class RetrievalInput:
    """What the model sends to the retrieval tool: a query and an optional filter clause."""
    query: str
    filter: FilterClause | None = ...

# Retriever (lugos.rag._runtime.retriever)
class Retriever(Protocol):
    """Retrieves passages for a query, within its mandatory filter."""
    async def retrieve(self, query: str, *, filter: Filter = ..., context: object = ..., signal: AbortSignal | None = ...) -> Retrieval:
        """Retrieve the passages for `query`.

        `filter` adds clauses to the mandatory ones; `context` feeds a mandatory filter function.
        """
        ...

# SourceDocument (lugos.rag._domain.document)
@dataclass(frozen=True, slots=True, kw_only=True)
class SourceDocument:
    """A document to index. Its `metadata` is copied to each of its chunks."""
    document_id: str
    text: str
    metadata: Mapping[str, JsonValue] | None = ...

# chunk_markdown (lugos.rag._domain.chunker)
def chunk_markdown(markdown: str, options: ChunkOptions) -> tuple[Chunk, ...]:
    """Cut a Markdown document into chunks, in document order.

    The same text and options always give the same chunks. Raises `LugosConfigError` for invalid
    options, such as `overlap >= size`.
    """
    ...

# grounded_citations (lugos.rag._runtime.grounding)
def grounded_citations(*, cited: Callable[[AssistantMessage], Sequence[str]], tool: str = ..., feedback: Callable[[Sequence[str]], str] | None = ...) -> Middleware:
    """Return a middleware whose `after_model` hook guides the model on an ungrounded citation.

    A citation is ungrounded when no earlier result of `tool` in this run returned its passage
    id. `cited` gives the passage ids a reply cites: the application decides where its citations
    live. `feedback` writes the guidance from the distinct ungrounded ids, in citation order. A
    citation in the same reply as its search is not grounded yet, and a truncated result
    retrieves nothing. It checks grounding only: which reply means abstaining is the
    application's rule.
    """
    ...

# index_documents (lugos.rag._runtime.indexing)
async def index_documents(*, embedder: EmbeddingPort, vectors: VectorPort, chunking: ChunkOptions, documents: Sequence[SourceDocument], signal: AbortSignal | None = ...) -> IndexReport:
    """Index `documents` one after another.

    Each chunk gets the id `<document_id>#<index>` and the document's metadata plus its
    `headingPath`. Raises `LugosConfigError` for invalid chunk options, and `LugosError`
    (`embedding_invalid`) when the embedder returns a wrong count.
    """
    ...

# retrieval_tool (lugos.rag._runtime.retriever)
def retrieval_tool(retriever: Retriever, *, name: str = ..., description: str = ...) -> Tool[RetrievalInput]:
    """Return the retriever as a `read` tool for the model.

    Its result is the citation shape `{ abstain, passages }`; the model's `filter` adds a clause
    to the mandatory ones and can never replace them. A mandatory filter function that fails
    gives a `tool_failed` tool error.
    """
    ...

# retriever (lugos.rag._runtime.retriever)
def retriever(*, embedder: EmbeddingPort, vectors: VectorPort, mandatory_filter: MandatoryFilter, top_k: int, min_similarity: float | None = ..., source_keys: Sequence[str] = ...) -> Retriever:
    """Return a retriever.

    It embeds the query, queries `vectors` with the mandatory clauses followed by the retrieval's
    `filter`, checks every hit against them again and keeps the passages: by similarity
    descending, equal similarities by `id`, at most `top_k`, then those at or above
    `min_similarity` (no default: calibrate it for the embedding model on out-of-corpus
    questions). Each passage's `source` holds the metadata keys of `source_keys` it has. Raises
    `LugosConfigError` for an empty mandatory filter or clause, a `top_k` that is not a positive
    integer or a `min_similarity` that is not a finite number; `retrieve` raises it when a
    mandatory filter function returns an empty filter or has no `context`.
    """
    ...

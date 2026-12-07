# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Indexing that skips unchanged documents (ADR 0004, section 3), as the reference's.

A document whose fingerprint is unchanged is neither embedded nor written; a changed one is
chunked, embedded whole and replaced atomically.
"""

from collections.abc import Sequence
from dataclasses import dataclass, replace
from typing import NotRequired, Protocol, TypedDict

from lugos.core import (
    AbortController,
    AbortSignal,
    EmbeddingPort,
    EmbeddingRequest,
    LugosError,
    VectorPort,
    VectorRecord,
)

from .._domain.chunker import ChunkOptions, check_chunk_options, chunk_markdown
from .._domain.document import SourceDocument, fingerprint_source, normalize_text
from .fingerprint import sha256


class ListedDocument(TypedDict):
    """One listed document: its id and the fingerprint it was last stored with."""

    document_id: str
    fingerprint: str


class DocumentPage(TypedDict):
    """One page of `list_documents`, and the cursor of the next page unless it is the last."""

    items: Sequence[ListedDocument]
    cursor: NotRequired[str]


class ListableVectorPort(VectorPort, Protocol):
    """A `VectorPort` that also lists its documents (ADR 0020, section 7).

    So an application finds every document to erase or re-index. `limit` is an integer from 1 to
    1,000, another value raises `LugosConfigError` before any read; the cursor is opaque; the last
    page has none. Every document present for the whole paging is listed exactly once, one deleted
    between two pages is not listed and does not fail the paging, and the order is stable for
    unchanged documents. `listable_vector_port_contract` of `lugos.testing` checks an adapter.
    """

    async def list_documents(self, limit: int, cursor: str | None = None) -> DocumentPage:
        """Return at most `limit` documents after `cursor`, with their fingerprints."""
        ...


@dataclass(frozen=True, slots=True, kw_only=True)
class IndexReport:
    """The ids of the documents that were indexed and of those left unchanged, in input order."""

    indexed: tuple[str, ...]
    unchanged: tuple[str, ...]


async def index_documents(
    *,
    embedder: EmbeddingPort,
    vectors: VectorPort,
    chunking: ChunkOptions,
    documents: Sequence[SourceDocument],
    signal: AbortSignal | None = None,
) -> IndexReport:
    """Index `documents` one after another.

    Each chunk gets the id `<document_id>#<index>` and the document's metadata plus its
    `headingPath`. Raises `LugosConfigError` for invalid chunk options, and `LugosError`
    (`embedding_invalid`) when the embedder returns a wrong count.
    """
    check_chunk_options(chunking)
    signal = AbortController().signal if signal is None else signal
    indexed: list[str] = []
    unchanged: list[str] = []
    for source in documents:
        document = replace(source, text=normalize_text(source.text))
        document_id = document.document_id
        fingerprint = sha256(fingerprint_source(document, chunking, embedder.id))
        if await vectors.fingerprint(document_id) == fingerprint:
            unchanged.append(document_id)
            continue
        chunks = chunk_markdown(document.text, chunking)
        values = tuple(chunk.content for chunk in chunks)
        embeddings = (
            (await embedder.embed(EmbeddingRequest(values=values), signal)).embeddings
            if values
            else ()
        )
        if len(embeddings) != len(chunks):
            raise LugosError(
                "embedding_invalid",
                f"{embedder.id} returned {len(embeddings)} embeddings for {len(chunks)} chunks"
                f" of {document_id}",
            )
        records = [
            VectorRecord(
                id=f"{document_id}#{index}",
                document_id=document_id,
                content=chunk.content,
                metadata={**(document.metadata or {}), "headingPath": list(chunk.heading_path)},
                vector=embeddings[index],
            )
            for index, chunk in enumerate(chunks)
        ]
        await vectors.replace_document(document_id, fingerprint, records)
        indexed.append(document_id)
    return IndexReport(indexed=tuple(indexed), unchanged=tuple(unchanged))

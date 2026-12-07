# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Retrieval for lugos agents. Only the names of `__all__` are public."""

from ._domain.chunker import Chunk, ChunkOptions, chunk_markdown
from ._domain.document import SourceDocument
from ._domain.filter import Passage, Retrieval
from ._runtime.grounding import grounded_citations
from ._runtime.indexing import (
    DocumentPage,
    IndexReport,
    ListableVectorPort,
    ListedDocument,
    index_documents,
)
from ._runtime.retriever import (
    MandatoryFilter,
    RetrievalInput,
    Retriever,
    retrieval_tool,
    retriever,
)

__all__ = [
    "Chunk",
    "ChunkOptions",
    "DocumentPage",
    "IndexReport",
    "ListableVectorPort",
    "ListedDocument",
    "MandatoryFilter",
    "Passage",
    "Retrieval",
    "RetrievalInput",
    "Retriever",
    "SourceDocument",
    "chunk_markdown",
    "grounded_citations",
    "index_documents",
    "retrieval_tool",
    "retriever",
]

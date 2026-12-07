# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""A deterministic embedder and an in-memory `VectorPort` for offline tests, as the reference's.

They follow ADR 0004, sections 3 and 6. Every sum is a loop of additions in index order, as the
reference's `reduce`: the built-in `sum` of Python 3.12 and later compensates rounding, which
would change the last digits.
"""

import math
import unicodedata
from collections.abc import Sequence
from typing import NotRequired, Protocol, TypedDict

from lugos.core import (
    AbortSignal,
    EmbeddingPort,
    EmbeddingRequest,
    EmbeddingResponse,
    Filter,
    LugosConfigError,
    ReportedUsage,
    VectorHit,
    VectorPort,
    VectorRecord,
    matches_filter,
)


def _tokens(text: str) -> list[str]:
    """Return the lower-cased runs of letters and digits of `text`, after NFKC normalisation.

    A letter or a digit is a code point of a general category `L*` or `N*` in the interpreter's
    Unicode database (divergence D-17 for characters newer than it).
    """
    tokens: list[str] = []
    run: list[str] = []
    for char in unicodedata.normalize("NFKC", text).lower() + " ":
        if unicodedata.category(char)[0] in "LN":
            run.append(char)
        elif run:
            tokens.append("".join(run))
            run = []
    return tokens


def _fnv1a(token: str) -> int:
    """Return FNV-1a over the UTF-16 code units of `token`, as an unsigned 32-bit integer."""
    units = token.encode("utf-16-le", "surrogatepass")
    hash = 0x811C9DC5
    for index in range(0, len(units), 2):
        unit = int.from_bytes(units[index : index + 2], "little")
        hash = ((hash ^ unit) * 0x01000193) & 0xFFFFFFFF
    return hash


def _length(vector: Sequence[float]) -> float:
    """Return the Euclidean length as a sum of squares and a square root, both exact steps."""
    total = 0.0
    for value in vector:
        total += value * value
    return math.sqrt(total)


def _normalise(vector: list[float]) -> tuple[float, ...]:
    length = _length(vector)
    return tuple(vector) if length == 0 else tuple(value / length for value in vector)


class _HashEmbedder:
    def __init__(self, dimensions: int, id: str) -> None:
        self._dimensions = dimensions
        self._id = id

    @property
    def id(self) -> str:
        return self._id

    async def embed(self, request: EmbeddingRequest, signal: AbortSignal) -> EmbeddingResponse:
        signal.throw_if_aborted()
        size = self._dimensions if request.dimensions is None else request.dimensions
        input_tokens = 0
        embeddings: list[tuple[float, ...]] = []
        for value in request.values:
            vector = [0.0] * size
            for token in _tokens(value):
                hash = _fnv1a(token)
                vector[hash % size] += -1 if hash & 0x80000000 else 1
                input_tokens += 1
            embeddings.append(_normalise(vector))
        return EmbeddingResponse(
            embeddings=tuple(embeddings), usage=ReportedUsage(input_tokens=input_tokens)
        )


def _positive_integer(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value >= 1


def hash_embedder(dimensions: int, id: str | None = None) -> EmbeddingPort:
    """Return an `EmbeddingPort` that hashes each token of a text into one of `dimensions` buckets.

    Each token adds 1 or -1, the sign taken from its hash, and the result is L2-normalised. Texts
    sharing tokens get close vectors, whatever their case and punctuation; a text without tokens
    gets a zero vector. No model, no network: the same text always gives the same vector. `id`
    defaults to `hash:<dimensions>`. Raises `LugosConfigError` unless `dimensions` is a positive
    integer.
    """
    if not _positive_integer(dimensions):
        raise LugosConfigError(
            f"hash_embedder: dimensions must be a positive integer, not {dimensions}"
        )
    return _HashEmbedder(dimensions, f"hash:{dimensions}" if id is None else id)


def _cosine(a: Sequence[float], b: Sequence[float]) -> float:
    if len(a) != len(b):
        raise ValueError(
            f"memory_vector_port: a vector of {len(a)} dimensions, a query of {len(b)} dimensions"
        )
    dot = 0.0
    for x, y in zip(a, b, strict=True):
        dot += x * y
    lengths = _length(a) * _length(b)
    return 0 if lengths == 0 else dot / lengths


def _utf16(text: str) -> bytes:
    """Return the sort key of a string: its UTF-16 code units, as the reference compares strings."""
    return text.encode("utf-16-be", "surrogatepass")


class ListedDocumentShape(TypedDict):
    """One listed document: its id and the fingerprint it was last stored with."""

    document_id: str
    fingerprint: str


class DocumentPageShape(TypedDict):
    """One page of `list_documents`, and the cursor of the next page unless it is the last."""

    items: Sequence[ListedDocumentShape]
    cursor: NotRequired[str]


class ListableVectorPortShape(VectorPort, Protocol):
    """A `VectorPort` that also lists its documents, declared structurally.

    This distribution cannot import `lugos.rag`, whose `ListableVectorPort` is declared the same
    way. `limit` is an integer from 1 to 1,000, another value raises `LugosConfigError` before any
    read; the cursor is opaque; the last page has none. Every document present for the whole
    paging is listed exactly once, one deleted between two pages is not listed, and the order is
    stable for unchanged documents.
    """

    async def list_documents(self, limit: int, cursor: str | None = None) -> DocumentPageShape:
        """Return at most `limit` documents after `cursor`, with their fingerprints."""
        ...


class _MemoryVectorPort:
    def __init__(self) -> None:
        self._documents: dict[str, tuple[str, tuple[VectorRecord, ...]]] = {}

    async def replace_document(
        self, document_id: str, fingerprint: str, chunks: Sequence[VectorRecord]
    ) -> None:
        self._documents[document_id] = (fingerprint, tuple(chunks))

    async def fingerprint(self, document_id: str) -> str | None:
        stored = self._documents.get(document_id)
        return None if stored is None else stored[0]

    async def delete_document(self, document_id: str) -> None:
        self._documents.pop(document_id, None)

    async def query(self, vector: Sequence[float], top_k: int, filter: Filter) -> list[VectorHit]:
        hits = [
            VectorHit(
                id=record.id,
                document_id=record.document_id,
                content=record.content,
                metadata=record.metadata,
                similarity=_cosine(record.vector, vector),
            )
            for _, records in self._documents.values()
            for record in records
            if matches_filter(record.metadata, filter)
        ]
        hits.sort(key=lambda hit: (-hit.similarity, _utf16(hit.id)))
        return hits[: max(0, top_k)]

    async def list_documents(self, limit: int, cursor: str | None = None) -> DocumentPageShape:
        if not _positive_integer(limit) or limit > 1_000:
            raise LugosConfigError("memory_vector_port: `limit` is an integer from 1 to 1,000")
        after = sorted(id for id in self._documents if cursor is None or id > cursor)
        items: list[ListedDocumentShape] = [
            {"document_id": id, "fingerprint": self._documents[id][0]} for id in after[:limit]
        ]
        return (
            {"items": items, "cursor": items[-1]["document_id"]}
            if len(after) > limit
            else {"items": items}
        )


def memory_vector_port() -> ListableVectorPortShape:
    """Return a `ListableVectorPortShape` held in memory.

    `query` keeps the records whose metadata satisfies the filter, as `matches_filter` defines it,
    scores them by cosine similarity (0 against a zero vector), and returns at most `top_k`, by
    similarity descending, equal similarities by `id`. A query vector of another size than a
    stored one raises `ValueError`. `list_documents` lists in ascending order of document id by
    Unicode code point; the cursor is the last id listed.
    """
    return _MemoryVectorPort()

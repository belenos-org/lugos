# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The vector port."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Protocol

from .._domain.filter import Filter
from .._domain.json import JsonValue


@dataclass(frozen=True, slots=True, kw_only=True)
class VectorRecord:
    """One stored chunk of a document, with its embedding."""

    id: str
    document_id: str
    content: str
    metadata: Mapping[str, JsonValue]
    vector: Sequence[float]


@dataclass(frozen=True, slots=True, kw_only=True)
class VectorHit:
    """One query result: a stored chunk without its vector; `similarity` is higher-is-better."""

    id: str
    document_id: str
    content: str
    metadata: Mapping[str, JsonValue]
    similarity: float


class VectorPort(Protocol):
    """A vector store, implemented by an adapter.

    `replace_document` is atomic: the document's old chunks disappear and the new ones appear
    together. `query` returns only hits whose metadata satisfies every clause of `filter`, as
    `matches_filter` defines it.
    """

    async def replace_document(
        self, document_id: str, fingerprint: str, chunks: Sequence[VectorRecord]
    ) -> None:
        """Replace every chunk of the document, and its fingerprint, at once."""
        ...

    async def fingerprint(self, document_id: str) -> str | None:
        """Return the document's last stored fingerprint, or None for an unknown document."""
        ...

    async def delete_document(self, document_id: str) -> None:
        """Remove every chunk of the document, and its fingerprint."""
        ...

    async def query(
        self, vector: Sequence[float], top_k: int, filter: Filter
    ) -> Sequence[VectorHit]:
        """Return at most `top_k` hits whose metadata satisfies `filter`, best first."""
        ...

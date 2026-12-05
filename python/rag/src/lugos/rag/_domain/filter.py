# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Retrieval that cannot leave its boundaries (ADR 0004, section 3), as the reference's.

The mandatory filter is checked when it is set, concatenated with other clauses, never merged,
and checked again on every hit, so that an adapter that ignores filters still cannot leak a
passage.
"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from types import MappingProxyType

from lugos.core import Filter, FilterClause, JsonValue, LugosConfigError, VectorHit, matches_filter


@dataclass(frozen=True, slots=True, kw_only=True)
class Passage:
    """A retrieved passage: the citation shape that scorers read from tool results."""

    id: str
    document_id: str
    content: str
    similarity: float
    source: Mapping[str, JsonValue]
    """The metadata the caller chose to expose, through the retriever's `source_keys`."""


@dataclass(frozen=True, slots=True, kw_only=True)
class Retrieval:
    """The result of retrieval: it abstains exactly when no passage remains."""

    abstain: bool
    passages: tuple[Passage, ...]


def check_mandatory(filter: Filter) -> tuple[FilterClause, ...]:
    """Return a read-only copy of a mandatory filter and of each clause.

    A later change by the caller cannot empty it. Raises `LugosConfigError` when it or a clause is
    empty.
    """
    if len(filter) == 0 or any(len(clause) == 0 for clause in filter):
        raise LugosConfigError(
            "a mandatory filter needs at least one clause, and each clause at least one key"
        )
    return tuple(MappingProxyType(dict(clause)) for clause in filter)


def _utf16(text: str) -> bytes:
    return text.encode("utf-16-be", "surrogatepass")


def select(
    hits: Sequence[VectorHit],
    filter: Filter,
    *,
    top_k: int,
    min_similarity: float | None,
    source_keys: Sequence[str],
) -> Retrieval:
    """Return the passages among `hits`.

    Those whose metadata satisfies `filter`, by similarity descending and equal similarities by
    `id`, at most `top_k`, then those at or above `min_similarity`.
    """
    kept = sorted(
        (hit for hit in hits if matches_filter(hit.metadata, filter)),
        key=lambda hit: (-hit.similarity, _utf16(hit.id)),
    )[:top_k]
    passages = tuple(
        Passage(
            id=hit.id,
            document_id=hit.document_id,
            content=hit.content,
            similarity=hit.similarity,
            source={key: hit.metadata[key] for key in source_keys if key in hit.metadata},
        )
        for hit in kept
        if min_similarity is None or hit.similarity >= min_similarity
    )
    return Retrieval(abstain=len(passages) == 0, passages=passages)


def retrieval_to_json(retrieval: Retrieval) -> JsonValue:
    """Return the citation shape `{ abstain, passages }` that the retrieval tool returns."""
    return {
        "abstain": retrieval.abstain,
        "passages": [
            {
                "id": passage.id,
                "documentId": passage.document_id,
                "content": passage.content,
                "similarity": passage.similarity,
                "source": dict(passage.source),
            }
            for passage in retrieval.passages
        ],
    }

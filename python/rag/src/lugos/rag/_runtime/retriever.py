# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The retriever (ADR 0004, section 3), as the reference's.

The mandatory filter fails closed: an empty one raises at construction or, from the run's
context, fails the retrieval.
"""

import math
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Protocol, TypeAlias

from lugos.core import (
    AbortController,
    AbortSignal,
    EmbeddingPort,
    EmbeddingRequest,
    Filter,
    FilterClause,
    Invalid,
    Issue,
    JsonValue,
    LugosConfigError,
    LugosError,
    Tool,
    ToolContext,
    ToolError,
    Valid,
    VectorPort,
)

from .._domain.filter import Retrieval, check_mandatory, retrieval_to_json, select

MandatoryFilter: TypeAlias = Filter | Callable[[object], Filter]
"""A filter, or a function of the run's `context` that returns one."""


class Retriever(Protocol):
    """Retrieves passages for a query, within its mandatory filter."""

    async def retrieve(
        self,
        query: str,
        *,
        filter: Filter = (),
        context: object = None,
        signal: AbortSignal | None = None,
    ) -> Retrieval:
        """Retrieve the passages for `query`.

        `filter` adds clauses to the mandatory ones; `context` feeds a mandatory filter function.
        """
        ...


class _Retriever:
    def __init__(
        self,
        embedder: EmbeddingPort,
        vectors: VectorPort,
        mandatory: Callable[[object], tuple[FilterClause, ...]],
        top_k: int,
        min_similarity: float | None,
        source_keys: Sequence[str],
    ) -> None:
        self._embedder = embedder
        self._vectors = vectors
        self._mandatory = mandatory
        self._top_k = top_k
        self._min_similarity = min_similarity
        self._source_keys = tuple(source_keys)

    async def retrieve(
        self,
        query: str,
        *,
        filter: Filter = (),
        context: object = None,
        signal: AbortSignal | None = None,
    ) -> Retrieval:
        # The mandatory clauses, then the others: a key of `filter` never replaces a mandatory one.
        clauses = (*self._mandatory(context), *filter)
        request = EmbeddingRequest(values=(query,))
        signal = AbortController().signal if signal is None else signal
        embeddings = (await self._embedder.embed(request, signal)).embeddings
        if not embeddings:
            raise LugosError("embedding_invalid", f"{self._embedder.id} returned no embedding")
        hits = await self._vectors.query(embeddings[0], self._top_k, clauses)
        return select(
            hits,
            clauses,
            top_k=self._top_k,
            min_similarity=self._min_similarity,
            source_keys=self._source_keys,
        )


def _positive_integer(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value >= 1


def _finite(value: object) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def retriever(
    *,
    embedder: EmbeddingPort,
    vectors: VectorPort,
    mandatory_filter: MandatoryFilter,
    top_k: int,
    min_similarity: float | None = None,
    source_keys: Sequence[str] = (),
) -> Retriever:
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
    if not _positive_integer(top_k):
        raise LugosConfigError(f"topK must be a positive integer, not {top_k}")
    if min_similarity is not None and not _finite(min_similarity):
        raise LugosConfigError(f"minSimilarity must be a finite number, not {min_similarity}")
    if callable(mandatory_filter):
        compute = mandatory_filter

        def mandatory(context: object) -> tuple[FilterClause, ...]:
            if context is None:
                raise LugosConfigError("the mandatory filter function needs the run context")
            return check_mandatory(compute(context))

    else:
        fixed = check_mandatory(mandatory_filter)

        def mandatory(context: object) -> tuple[FilterClause, ...]:
            return fixed

    return _Retriever(embedder, vectors, mandatory, top_k, min_similarity, source_keys)


@dataclass(frozen=True, slots=True, kw_only=True)
class RetrievalInput:
    """What the model sends to the retrieval tool: a query and an optional filter clause."""

    query: str
    filter: FilterClause | None = None


_DESCRIPTION = (
    "Searches the indexed documents. Returns passages to answer from and cite by id, or"
    " abstain: true when nothing relevant enough was found."
)
_EXPECTED = "expected { query: string, filter?: { key: string | number | boolean | null } }"


def _validate(value: JsonValue) -> Valid[RetrievalInput] | Invalid:
    """Accept `{ query, filter? }`, the filter a mapping of scalar values, and nothing else."""
    if isinstance(value, dict) and set(value) <= {"query", "filter"}:
        query, filter = value.get("query"), value.get("filter", {})
        if isinstance(query, str) and isinstance(filter, dict):
            clause: dict[str, str | int | float | bool | None] = {
                key: item
                for key, item in filter.items()
                if item is None or isinstance(item, (str, int, float))
            }
            if len(clause) == len(filter):
                return Valid(
                    value=RetrievalInput(query=query, filter=clause if "filter" in value else None)
                )
    return Invalid(issues=(Issue(message=_EXPECTED),))


def retrieval_tool(
    retriever: Retriever, *, name: str = "search", description: str = _DESCRIPTION
) -> Tool[RetrievalInput]:
    """Return the retriever as a `read` tool for the model.

    Its result is the citation shape `{ abstain, passages }`; the model's `filter` adds a clause
    to the mandatory ones and can never replace them. A mandatory filter function that fails
    gives a `tool_failed` tool error.
    """

    async def execute(input: RetrievalInput, ctx: ToolContext) -> JsonValue | ToolError:
        extra = () if input.filter is None else (input.filter,)
        try:
            retrieval = await retriever.retrieve(
                input.query, filter=extra, context=ctx.context, signal=ctx.signal
            )
        except LugosConfigError as error:
            return ToolError(code="tool_failed", message=error.message)
        return retrieval_to_json(retrieval)

    return Tool[RetrievalInput](
        name=name,
        description=description,
        input_schema={
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "What to search for."},
                "filter": {
                    "type": "object",
                    "description": "Optional metadata values every passage must have.",
                    "additionalProperties": {"type": ["string", "number", "boolean", "null"]},
                },
            },
            "required": ["query"],
            "additionalProperties": False,
        },
        effect="read",
        execute=execute,
        validate=_validate,
    )

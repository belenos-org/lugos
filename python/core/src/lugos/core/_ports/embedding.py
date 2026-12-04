# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The embedding port."""

from dataclasses import dataclass
from typing import Protocol

from .._domain.usage import ReportedUsage
from .abort import AbortSignal


@dataclass(frozen=True, slots=True, kw_only=True)
class EmbeddingRequest:
    """The values to embed, in order, and the dimension asked for, if any."""

    values: tuple[str, ...]
    dimensions: int | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class EmbeddingResponse:
    """One embedding per value, in input order; `usage` holds `input_tokens` when reported."""

    embeddings: tuple[tuple[float, ...], ...]
    usage: ReportedUsage | None = None


class EmbeddingPort(Protocol):
    """An embedding model, implemented by an adapter."""

    @property
    def id(self) -> str:
        """`provider:model`."""
        ...

    async def embed(self, request: EmbeddingRequest, signal: AbortSignal) -> EmbeddingResponse:
        """Embed the request's values; once `signal` fires, raise its reason, unwrapped."""
        ...

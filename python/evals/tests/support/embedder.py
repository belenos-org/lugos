# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""A word embedder standing in for the reference's `hashEmbedder` (`lugos.testing` has none yet).

Each run of ASCII letters and digits, lowercased, adds 1 to the dimension its FNV-1a hash selects;
a text without such a run embeds to a zero vector.
"""

import re

from lugos.core import AbortSignal, EmbeddingRequest, EmbeddingResponse


class WordEmbedder:
    """An offline embedder of words into `dimensions` counts."""

    def __init__(self, dimensions: int) -> None:
        """Keep the dimension count."""
        self.dimensions = dimensions

    @property
    def id(self) -> str:
        """`test:words`."""
        return "test:words"

    def _vector(self, text: str) -> tuple[float, ...]:
        vector = [0.0] * self.dimensions
        for word in re.findall(r"[A-Za-z0-9]+", text):
            hash = 0x811C9DC5
            for byte in word.lower().encode("ascii"):
                hash = ((hash ^ byte) * 0x01000193) % 2**32
            vector[hash % self.dimensions] += 1
        return tuple(vector)

    async def embed(self, request: EmbeddingRequest, signal: AbortSignal) -> EmbeddingResponse:
        """Embed each value."""
        return EmbeddingResponse(embeddings=tuple(self._vector(text) for text in request.values))

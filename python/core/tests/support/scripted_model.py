# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Local test doubles for the core's tests, as the reference's core tests keep their own."""

from collections.abc import AsyncIterator, Sequence

from lugos.core import (
    AbortSignal,
    FinishPart,
    FinishReason,
    IdGen,
    ModelRequest,
    ModelStreamPart,
    ReportedUsage,
    TextDeltaPart,
)


class ScriptedModel:
    """Each model call consumes one turn of the script; a model call past the script raises."""

    def __init__(self, turns: Sequence[Sequence[ModelStreamPart]]) -> None:
        """Keep the turns and record every request."""
        self.id = "test:scripted"
        self.requests: list[ModelRequest] = []
        self._turns = turns

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Yield the next turn's parts."""
        self.requests.append(request)
        if len(self.requests) > len(self._turns):
            raise RuntimeError(f"unscripted model call {len(self.requests)}")
        for part in self._turns[len(self.requests) - 1]:
            yield part


def text_turn(
    deltas: Sequence[str], input_tokens: int = 10, output_tokens: int = 5
) -> list[ModelStreamPart]:
    """Return a text reply streamed in the given deltas, with reported usage."""
    parts: list[ModelStreamPart] = [TextDeltaPart(delta=delta) for delta in deltas]
    usage = ReportedUsage(input_tokens=input_tokens, output_tokens=output_tokens)
    parts.append(FinishPart(finish_reason=FinishReason(unified="stop"), usage=usage))
    return parts


class SequentialIds(IdGen):
    """Ids `<prefix>1`, `<prefix>2`, …"""

    def __init__(self, prefix: str = "id-") -> None:
        """Start the count at zero."""
        self._prefix = prefix
        self._count = 0

    def next(self) -> str:
        """Return the next id."""
        self._count += 1
        return f"{self._prefix}{self._count}"

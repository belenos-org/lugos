# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""A port that hands each model call to the port the caller chooses (ADR 0015, section 7)."""

from collections.abc import Callable
from dataclasses import dataclass

from lugos.core import AbortSignal, ModelPort, ModelRequest

from .streams import Parts, close


@dataclass(frozen=True, slots=True, eq=False)
class _Routed:
    _choose: Callable[[ModelRequest], ModelPort]
    id: str

    async def stream(self, request: ModelRequest, signal: AbortSignal) -> Parts:
        parts = self._choose(request).stream(request, signal)
        try:
            async for part in parts:
                yield part
        finally:
            await close(parts)


def routed_model(choose: Callable[[ModelRequest], ModelPort], *, id: str) -> ModelPort:
    """Return a port that streams each model call through the port `choose(request)` returns.

    Its parts are yielded unchanged, and the chosen port receives the same signal. `choose` is
    called when the stream is first read; when it raises, the stream raises its error and no port
    is called. `id` is the caller's.
    """
    return _Routed(choose, id)

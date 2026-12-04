# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""A scripted model and a fixed clock, so that a run is the same on every test run."""

from collections.abc import AsyncIterator, Sequence
from typing import TypeAlias

from lugos.core import AbortSignal, Clock, ModelRequest, ModelStreamPart

Turn: TypeAlias = Sequence[ModelStreamPart]
"""One scripted reply: the parts a single model call yields, in order."""


async def _replay(turn: Turn, signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
    for part in turn:
        signal.throw_if_aborted()
        yield part


class FakeModel:
    """A scripted `ModelPort` that also exposes every request it received, in order."""

    def __init__(self, script: Sequence[Turn], id: str) -> None:
        """Keep the script; use `fake_model`."""
        self._script = tuple(script)
        self._requests: list[ModelRequest] = []
        self._id = id

    @property
    def id(self) -> str:
        """`provider:model`, `fake:model` by default."""
        return self._id

    @property
    def requests(self) -> Sequence[ModelRequest]:
        """The requests received, in order, the failed model call's included; a copy."""
        return tuple(self._requests)

    def stream(self, request: ModelRequest, signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
        """Yield the next turn as given; a model call past the script raises at once."""
        self._requests.append(request)
        if len(self._requests) > len(self._script):
            raise RuntimeError(
                f"fakeModel: model call {len(self._requests)} has no scripted turn"
                f" (the script has {len(self._script)})"
            )
        return _replay(self._script[len(self._requests) - 1], signal)


def fake_model(script: Sequence[Turn], id: str = "fake:model") -> FakeModel:
    """Return a model port that answers each model call with the next turn of `script`, as given.

    It neither validates nor repairs a turn. Once the call's signal has fired, iteration raises
    `signal.reason`, unwrapped, and yields nothing more.
    """
    return FakeModel(script, id)


class _FixedClock:
    def __init__(self, start: int, step: int) -> None:
        self._next = start
        self._step = step

    def now(self) -> int:
        now = self._next
        self._next += self._step
        return now


def fixed_clock(start: int, step: int = 0) -> Clock:
    """Return a clock whose `now()` returns `start`, then advances by `step` milliseconds."""
    return _FixedClock(start, step)

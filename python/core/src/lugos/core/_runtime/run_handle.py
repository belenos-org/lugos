# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The handle of a run: its events and its result."""

from collections.abc import AsyncIterator, Coroutine

from .._domain.events import AgentEvent
from .._domain.run_result import RunResult, result_from_events


class RunHandle:
    """A run: iterate it with `async for` for its events, and await `result` for its outcome."""

    def __init__(self, events: AsyncIterator[AgentEvent]) -> None:
        """Wrap the run's event stream; nothing runs until it is iterated or awaited."""
        self._events = events
        self._seen: list[AgentEvent] = []

    async def _iterate(self) -> AsyncIterator[AgentEvent]:
        async for event in self._events:
            self._seen.append(event)
            yield event

    def __aiter__(self) -> AsyncIterator[AgentEvent]:
        """Return the run's events, as they happen."""
        return self._iterate()

    @property
    def result(self) -> Coroutine[None, None, RunResult]:
        """The run's result, folded from its events; awaiting it runs the rest of the run."""
        return self._settle()

    async def _settle(self) -> RunResult:
        async for _ in self._iterate():
            pass
        return result_from_events(self._seen)

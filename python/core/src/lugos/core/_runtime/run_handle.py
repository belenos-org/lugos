# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The handle of a run: its events and its result."""

import asyncio
from collections.abc import AsyncGenerator, Callable
from typing import Literal

from .._domain.errors import LugosError
from .._domain.events import AgentEvent, RunFailed, RunFinished
from .._domain.run_result import RunResult, result_from_events


class RunHandle:
    """A single-consumer stream of a run's events, plus its result folded from the same events.

    Nothing runs until the handle is iterated with `async for` or `result` is read. When nobody
    iterates, awaiting `result` drains the stream itself. A second iteration, or one after
    `result` claimed the stream, raises `LugosError` `run_consumed`. Closing the iteration before
    the run ended (`aclose()`) aborts the run; cancelling the consumer's task fires the tools'
    signal and raises `CancelledError` to it. Until the run ends, each read of `result` gives a new
    future: cancelling one (`asyncio.wait_for`, `asyncio.timeout`) aborts the run, and a later
    await gives the aborted result.
    """

    def __init__(self, source: AsyncGenerator[AgentEvent, None], stop: Callable[[], None]) -> None:
        """Wrap the run's event stream and the function that aborts the run."""
        self._source = source
        self._stop = stop
        self._seen: list[AgentEvent] = []
        self._consumer: Literal["iterator", "result"] | None = None
        self._result: asyncio.Task[RunResult] | None = None
        self._ended = False
        self._released = asyncio.Event()

    async def _pull(self) -> AgentEvent | None:
        try:
            event = await anext(self._source)
        except StopAsyncIteration:
            self._released.set()
            return None
        except asyncio.CancelledError:
            self._stop()
            raise
        self._seen.append(event)
        self._ended = self._ended or isinstance(event, (RunFinished, RunFailed))
        return event

    def __aiter__(self) -> AsyncGenerator[AgentEvent, None]:
        """Return the run's events, as they happen."""
        if self._consumer is not None:
            raise LugosError(
                "run_consumed", f"the run's events were already consumed by {self._consumer}"
            )
        self._consumer = "iterator"
        return self._iterate()

    async def _iterate(self) -> AsyncGenerator[AgentEvent, None]:
        try:
            while (event := await self._pull()) is not None:
                yield event
        finally:
            # Closed early, before `result` was read: the run is aborted and drained.
            if self._result is None:
                if not self._ended:
                    self._stop()
                while await self._pull() is not None:
                    pass
            self._released.set()

    @property
    def result(self) -> "asyncio.Future[RunResult]":
        """The run's result, folded from its events; awaiting it runs the rest of the run.

        Until the run ends, every read gives a new future that the one shared drain settles, so
        cancelling a waiter aborts the run without losing its result; once it ended, every read
        gives the same settled future.
        """
        if self._result is None:
            if self._consumer is None:
                self._consumer = "result"
            self._result = asyncio.ensure_future(self._drain(self._consumer == "iterator"))
        drain = self._result
        if drain.done():
            # Ended: the drain is settled and nobody can cancel it any more.
            return drain
        waiter: asyncio.Future[RunResult] = drain.get_loop().create_future()

        def settle(done: "asyncio.Task[RunResult]") -> None:
            error = None if done.cancelled() else done.exception()
            if waiter.done():
                return
            if done.cancelled():
                waiter.cancel()
            elif error is not None:
                waiter.set_exception(error)
            else:
                waiter.set_result(done.result())

        def give_up(given: "asyncio.Future[RunResult]") -> None:
            if given.cancelled() and not drain.done():
                self._stop()

        drain.add_done_callback(settle)
        waiter.add_done_callback(give_up)
        return waiter

    async def _drain(self, after_iterator: bool) -> RunResult:
        if after_iterator:
            await self._released.wait()
        while await self._pull() is not None:
            pass
        return result_from_events(self._seen)

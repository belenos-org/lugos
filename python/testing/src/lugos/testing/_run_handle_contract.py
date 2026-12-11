# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Runner-agnostic contract suite for agent wrappers, as the reference's (ADR 0028).

The run-handle protocol that a wrapper such as a traced, audited or scored agent keeps. A case
raises `AssertionError` naming the broken rule; the cases import no test runner.
"""

import asyncio
from collections.abc import AsyncIterator, Callable
from typing import Protocol, TypeAlias

from lugos.core import (
    AbortController,
    AbortSignal,
    Agent,
    AgentEvent,
    Budget,
    FinishPart,
    FinishReason,
    LugosError,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    ReportedUsage,
    RunHandle,
    TextDelta,
    TextDeltaPart,
    define_agent,
)

from ._contracts import ContractCase
from ._fakes import fixed_clock
from ._ids import sequential_ids


class WrappedAgent(Protocol):
    """What a wrapper returns: an object that runs like an `Agent`."""

    @property
    def name(self) -> str:
        """The agent's name."""
        ...

    def run(
        self,
        input: str | None = None,
        *,
        signal: AbortSignal | None = None,
        model: ModelPort | None = None,
    ) -> RunHandle:
        """Start a run; nothing happens until its handle is iterated or awaited."""
        ...


AgentWrapper: TypeAlias = Callable[[Agent], WrappedAgent]
"""Returns the wrapper under test around an agent, for example `lambda a: traced_agent(a, ...)`."""


class _Model:
    """Answers `ab`; with `hold`, it waits after `a` until its signal fires."""

    id = "contract:model"

    def __init__(self, hold: bool = False) -> None:
        self.signals: list[AbortSignal] = []
        self._hold = hold

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        self.signals.append(signal)
        yield TextDeltaPart(delta="a")
        if self._hold:
            await signal.wait()
        signal.throw_if_aborted()
        yield TextDeltaPart(delta="b")
        usage = ReportedUsage(output_tokens=2)
        yield FinishPart(finish_reason=FinishReason(unified="stop"), usage=usage)


def _agent(model: ModelPort) -> Agent:
    """Return an agent on `model`; a fixed clock and sequential ids make two runs equal."""
    budget = Budget(max_steps=1)
    return define_agent(
        name="contract", model=model, budget=budget, clock=fixed_clock(0), ids=sequential_ids()
    )


def _same(what: str, actual: object, expected: object) -> None:
    if actual != expected:
        raise AssertionError(f"{what}: expected {expected!r}, got {actual!r}")


async def _rest(events: AsyncIterator[AgentEvent]) -> list[AgentEvent]:
    return [event async for event in events]


async def _first_delta(events: AsyncIterator[AgentEvent]) -> None:
    async for event in events:
        if isinstance(event, TextDelta):
            return
    raise AssertionError("the run ended before its first text.delta")


def _consumed(what: str, consume: Callable[[], object]) -> None:
    try:
        consume()
    except LugosError as error:
        _same(f"{what} raised", error.code, "run_consumed")
        return
    raise AssertionError(f"{what} raised: expected 'run_consumed', got no error")


def run_handle_contract(wrap: AgentWrapper) -> list[ContractCase]:
    """Return the run-handle contract cases.

    `wrap(agent)` returns the wrapper under test around `agent`, an agent of the contract's own on
    a scripted model; each case wraps fresh agents. Closing an iteration early is `aclose()`.
    """

    def run(
        hold: bool = False, signal: AbortSignal | None = None, model: ModelPort | None = None
    ) -> tuple[RunHandle, list[AbortSignal]]:
        port = _Model(hold)
        return wrap(_agent(port)).run("Go", signal=signal, model=model), port.signals

    def plain() -> RunHandle:
        return _agent(_Model()).run("Go")

    async def result_only() -> None:
        _same("result", await run()[0].result, await plain().result)

    async def events() -> None:
        handle = run()[0]
        _same("events", [event async for event in handle], await _rest(aiter(plain())))
        _same("result", await handle.result, await plain().result)

    async def consumed() -> None:
        first = run()[0]
        await _rest(aiter(first))
        _consumed("a second iteration", lambda: aiter(first))
        second = run()[0]
        await second.result
        _consumed("an iteration after result", lambda: aiter(second))

    async def during() -> None:
        handle = run()[0]
        iterator = aiter(handle)
        first = await anext(iterator)
        result = handle.result
        _same("events", [first, *await _rest(iterator)], await _rest(aiter(plain())))
        _same("result", await result, await plain().result)

    async def break_before() -> None:
        handle, signals = run(hold=True)
        iterator = aiter(handle)
        await _first_delta(iterator)
        closing = asyncio.ensure_future(iterator.aclose())
        await asyncio.sleep(0)
        if not signals[0].aborted:
            closing.cancel()
            raise AssertionError("model signal aborted: expected True, got False")
        await closing
        _same("stop reason", (await handle.result).stop_reason, "aborted")

    async def break_after() -> None:
        handle, signals = run()
        iterator = aiter(handle)
        await _first_delta(iterator)
        result = handle.result
        await iterator.aclose()
        _same("result", await result, await plain().result)
        _same("model signal aborted", signals[0].aborted, False)

    async def caller_signal() -> None:
        caller = AbortController()
        handle, signals = run(hold=True, signal=caller.signal)
        iterator = aiter(handle)
        await _first_delta(iterator)
        caller.abort()
        _same("model signal aborted", signals[0].aborted, True)
        await _rest(iterator)
        _same("stop reason", (await handle.result).stop_reason, "aborted")

    async def options() -> None:
        other = _Model()
        handle, signals = run(model=other)
        _same("result", await handle.result, await plain().result)
        calls = [len(other.signals), len(signals)]
        _same("model calls of the per-run model, then of the agent", calls, [1, 0])

    return [
        ContractCase(
            name="reading only result runs the run and gives the inner run's result",
            run=result_only,
        ),
        ContractCase(
            name="iterating yields the inner run's events unchanged, then result gives its result",
            run=events,
        ),
        ContractCase(
            name=(
                "a second iteration, or one after result was read, throws LugosError run_consumed"
            ),
            run=consumed,
        ),
        ContractCase(
            name=(
                "result read while iterating resolves once the iteration ends, every event to the "
                "iterator"
            ),
            run=during,
        ),
        ContractCase(
            name=(
                "breaking out before result is read aborts the model call, and the run ends aborted"
            ),
            run=break_before,
        ),
        ContractCase(
            name=(
                "breaking out after result was read leaves the run to end, and result gives its end"
            ),
            run=break_after,
        ),
        ContractCase(
            name="the caller's signal reaches the model call: aborting it ends the run aborted",
            run=caller_signal,
        ),
        ContractCase(
            name="run options reach the inner run: a per-run model replaces the agent model",
            run=options,
        ),
    ]

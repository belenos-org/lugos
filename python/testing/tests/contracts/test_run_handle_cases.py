# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/testing/test/contracts/run-handle-cases.test.ts
"""The cases of run_handle_contract, each checked against wrappers that break its rule.

Each case fails on the violation it names. These guard the contract suite itself; how a wrapper
author uses it is in tests/usage/test_check_an_agent_wrapper_with_the_run_handle_contract.py.
"""

import asyncio
from collections.abc import AsyncGenerator, Callable

from lugos.core import (
    AbortSignal,
    Agent,
    AgentEvent,
    ModelPort,
    RunHandle,
    RunResult,
    TextDelta,
)
from lugos.testing import AgentWrapper, OfflineAsyncTestCase, WrappedAgent, run_handle_contract


async def _failing(wrap: AgentWrapper, fragment: str = "") -> list[str]:
    cases = [case for case in run_handle_contract(wrap) if fragment in case.name]
    if not cases:
        raise AssertionError(f"no case named {fragment!r}")
    failed: list[str] = []
    for case in cases:
        try:
            await case.run()
        except AssertionError:
            failed.append(case.name)
    return failed


class _EachConsumerItsOwnRun(RunHandle):
    """Gives each iteration a run of its own: no consumer is refused."""

    def __init__(self, start: Callable[[], RunHandle]) -> None:
        super().__init__(aiter(start()), lambda: None)
        self._start = start

    def __aiter__(self) -> AsyncGenerator[AgentEvent, None]:
        return aiter(self._start())


class _Planted:
    """A wrapper whose `run` is `start(agent, signal, model)`."""

    def __init__(
        self,
        agent: Agent,
        start: Callable[[Agent, AbortSignal | None, ModelPort | None], RunHandle],
    ) -> None:
        self._agent = agent
        self._start = start

    @property
    def name(self) -> str:
        return self._agent.name

    def run(
        self,
        input: str | None = None,
        *,
        signal: AbortSignal | None = None,
        model: ModelPort | None = None,
    ) -> RunHandle:
        return self._start(self._agent, signal, model)


def _planted(
    start: Callable[[Agent, AbortSignal | None, ModelPort | None], RunHandle],
) -> AgentWrapper:
    def wrap(agent: Agent) -> WrappedAgent:
        return _Planted(agent, start)

    return wrap


def _consumed_twice(agent: Agent, signal: AbortSignal | None, model: ModelPort | None) -> RunHandle:
    return _EachConsumerItsOwnRun(lambda: agent.run("Go", signal=signal, model=model))


def _signal_dropped(agent: Agent, signal: AbortSignal | None, model: ModelPort | None) -> RunHandle:
    return agent.run("Go", model=model)


def _options_dropped(
    agent: Agent, signal: AbortSignal | None, model: ModelPort | None
) -> RunHandle:
    return agent.run("Go")


def _break_not_aborting(
    agent: Agent, signal: AbortSignal | None, model: ModelPort | None
) -> RunHandle:
    inner = agent.run("Go", signal=signal, model=model)

    async def events() -> AsyncGenerator[AgentEvent, None]:
        async for event in inner:
            yield event

    # The stop function does nothing: closing early leaves the model call running.
    return RunHandle(events(), lambda: None)


def _deltas_dropped(agent: Agent, signal: AbortSignal | None, model: ModelPort | None) -> RunHandle:
    inner = agent.run("Go", signal=signal, model=model)

    async def events() -> AsyncGenerator[AgentEvent, None]:
        async for event in inner:
            if not isinstance(event, TextDelta):
                yield event

    return RunHandle(events(), lambda: None)


class _ResultOfARunThatNeverRan(RunHandle):
    """Gives a result of its own: reading only `result` runs nothing."""

    @property
    def result(self) -> "asyncio.Future[RunResult]":
        future: asyncio.Future[RunResult] = asyncio.get_running_loop().create_future()
        future.set_result(RunResult(stop_reason="end"))
        return future


def _result_never_ran(
    agent: Agent, signal: AbortSignal | None, model: ModelPort | None
) -> RunHandle:
    inner = agent.run("Go", signal=signal, model=model)

    async def events() -> AsyncGenerator[AgentEvent, None]:
        async for event in inner:
            yield event

    return _ResultOfARunThatNeverRan(events(), lambda: None)


class RunHandleCasesTest(OfflineAsyncTestCase):
    """Each case of run_handle_contract against a wrapper that breaks its rule."""

    async def test_core_passes(self) -> None:
        """holds eight distinct cases, and the core agent, unwrapped, passes each"""
        names = [case.name for case in run_handle_contract(lambda agent: agent)]
        self.assertEqual(len(names), 8)
        self.assertEqual(len(set(names)), 8)
        self.assertEqual(await _failing(lambda agent: agent), [])

    async def test_planted(self) -> None:
        """a wrapper that breaks the rule of "%s" fails that case"""
        planted = [
            ("run_consumed", _consumed_twice),
            ("the caller's signal", _signal_dropped),
            ("run options", _options_dropped),
            ("breaking out before result", _break_not_aborting),
            ("yields the inner run", _deltas_dropped),
            ("reading only result", _result_never_ran),
        ]
        for fragment, start in planted:
            with self.subTest(fragment):
                # Only the named case runs: a broken wrapper may leave the others waiting.
                self.assertEqual(len(await _failing(_planted(start), fragment)), 1)

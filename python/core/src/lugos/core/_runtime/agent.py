# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Agents and their runs."""

from collections.abc import AsyncGenerator, Sequence
from typing import Never

from .._domain.budget import Budget
from .._domain.decision import HookName
from .._domain.errors import LugosConfigError
from .._domain.events import AgentEvent
from .._domain.messages import Message, SystemMessage, TextPart, UserMessage
from .._domain.model_call import ToolSpec
from .._domain.transition import Setup, Start, initial_run_state
from .._ports.abort import AbortController, AbortSignal
from .._ports.clock import Clock, IdGen
from .._ports.middleware import Middleware
from .._ports.model import ModelPort
from .._ports.tool import Tool
from .clock import system_clock
from .ids import random_ids
from .loop import LoopSetup, run_loop
from .run_handle import RunHandle

_HOOKS: tuple[tuple[HookName, str], ...] = (
    ("beforeModel", "before_model"),
    ("afterModel", "after_model"),
    ("beforeTool", "before_tool"),
    ("afterTool", "after_tool"),
)


class Agent:
    """An immutable agent definition, made by `define_agent`. It holds no run state."""

    def __init__(
        self,
        name: str,
        instructions: str | None,
        model: ModelPort,
        loop: tuple[tuple[Tool[Never], ...], int, tuple[Middleware, ...]],
        setup: Setup,
        clock: Clock,
        ids: IdGen,
    ) -> None:
        """Keep the checked configuration; use `define_agent`."""
        self.name: str = name
        self._instructions = instructions
        self._model = model
        self._tools, self._max_parallel_tools, self._middleware = loop
        self._setup = setup
        self._clock = clock
        self._ids = ids

    def run(
        self,
        input: str,
        *,
        context: object = None,
        signal: AbortSignal | None = None,
        model: ModelPort | None = None,
    ) -> RunHandle:
        """Start a run on `input`; nothing happens until its handle is iterated or awaited.

        `context` is the caller's own value, given to tools and hooks. `signal` aborts the run.
        `model` replaces the agent's model for this run only; it must have the same `id`.
        """
        run_model = self._model if model is None else model
        if run_model.id != self._model.id:
            raise LugosConfigError(
                f"a per-run model must have the id {self._model.id}, not {run_model.id}"
            )
        messages: list[Message] = [UserMessage(content=(TextPart(text=input),))]
        if self._instructions is not None:
            messages.insert(0, SystemMessage(content=self._instructions))
        state = initial_run_state(self.name, messages, self._setup)
        stop = AbortController()
        run_signal = stop.signal if signal is None else AbortSignal.any((signal, stop.signal))

        async def events() -> AsyncGenerator[AgentEvent, None]:
            start = Start(run_id=self._ids.next(), at=self._clock.now(), model=run_model.id)
            setup = LoopSetup(
                model=run_model,
                tools=self._tools,
                max_parallel_tools=self._max_parallel_tools,
                middleware=self._middleware,
                context=context,
                ids=self._ids,
                signal=run_signal,
                state=state,
                start=start,
            )
            async for event in run_loop(setup):
                yield event

        return RunHandle(events(), stop.abort)


def define_agent(
    *,
    name: str,
    model: ModelPort,
    budget: Budget,
    instructions: str | None = None,
    tools: Sequence[Tool[Never]] = (),
    max_parallel_tools: int = 4,
    middleware: Sequence[Middleware] = (),
    clock: Clock | None = None,
    ids: IdGen | None = None,
) -> Agent:
    """Check the configuration and return an agent. It performs no I/O and starts nothing.

    `clock` and `ids` default to the system time and random UUIDs; `max_parallel_tools` bounds the
    tool calls of one reply that run at the same time. Middleware hooks run in declaration order.
    Raises `LugosConfigError` for limits that are not a positive number of steps and of parallel
    tool calls or non-negative token counts, and for two tools of the same name.
    """
    if not _whole(max_parallel_tools, 1):
        raise LugosConfigError(
            f"maxParallelTools must be a positive integer, not {max_parallel_tools}"
        )
    if not _whole(budget.max_steps, 1):
        raise LugosConfigError(f"maxSteps must be a positive integer, not {budget.max_steps}")
    for limit, tokens in (
        ("maxInputTokens", budget.max_input_tokens),
        ("maxOutputTokens", budget.max_output_tokens),
    ):
        if tokens is not None and not _whole(tokens, 0):
            raise LugosConfigError(f"{limit} must be a non-negative integer, not {tokens}")
    # A later tool would silently replace an earlier one of the same name.
    names = [tool.name for tool in tools]
    twice = next((each for at, each in enumerate(names) if each in names[:at]), None)
    if twice is not None:
        raise LugosConfigError(f"two tools are named {twice}")
    hooks: tuple[HookName, ...] = tuple(
        hook
        for hook, attribute in _HOOKS
        if any(getattr(each, attribute) is not None for each in middleware)
    )
    setup = Setup(
        budget=budget,
        tools=tuple(
            ToolSpec(name=tool.name, description=tool.description, input_schema=tool.input_schema)
            for tool in tools
        ),
        hooks=hooks,
        prepares=any(each.prepare_model is not None for each in middleware),
    )
    loop = (tuple(tools), max_parallel_tools, tuple(middleware))
    clock = system_clock if clock is None else clock
    return Agent(name, instructions, model, loop, setup, clock, random_ids if ids is None else ids)


def _whole(value: object, least: int) -> bool:
    """Whether `value` is an integer, not a boolean, at least `least`."""
    return isinstance(value, int) and not isinstance(value, bool) and value >= least

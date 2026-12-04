# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/acceptance/long-run.test.ts
"""A long run (regression lugos-ho1)."""

import asyncio
from collections.abc import AsyncIterator

from lugos.core import (
    AbortSignal,
    AgentEvent,
    Budget,
    JsonValue,
    ModelRequest,
    ModelStreamPart,
    RunFailed,
    RunFinished,
    StepStarted,
    Tool,
    ToolContext,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.scripted_model import FixedClock, SequentialIds, tool_turn

STEPS = 10_000


class LoopingModel:
    """A model that asks for the `noop` tool at every step."""

    id = "test:looping"

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Yield a call to `noop`."""
        for part in tool_turn([("c", "noop", "{}")]):
            yield part


def nothing(_input: object, _ctx: ToolContext) -> JsonValue:
    """Do nothing."""
    return None


NOOP: Tool[object] = Tool(
    name="noop",
    description="Does nothing.",
    input_schema={"type": "object"},
    effect="read",
    execute=nothing,
)


class LongRunTest(OfflineAsyncTestCase):
    """A long run (regression lugos-ho1)."""

    async def test_long_run(self) -> None:
        """given a model that calls a tool at every step, when the run lasts ${steps} steps, then it
        ends with max_steps and exactly one terminal event
        """
        agent = define_agent(
            name="long",
            model=LoopingModel(),
            tools=[NOOP],
            budget=Budget(max_steps=STEPS),
            clock=FixedClock(),
            ids=SequentialIds(),
        )

        # unittest runs async tests in asyncio's debug mode, which records a traceback for every
        # task and multiplies the cost of each step; the bound is on the runtime, not on that.
        asyncio.get_running_loop().set_debug(False)
        started = 0
        terminals: list[AgentEvent] = []
        # The timeout is the time bound: a loop whose cost grows with each step does not finish.
        async with asyncio.timeout(30):
            async for event in agent.run("go"):
                if isinstance(event, StepStarted):
                    started += 1
                if isinstance(event, (RunFinished, RunFailed)):
                    terminals.append(event)

        self.assertEqual(started, STEPS)
        self.assertEqual(terminals, [RunFinished(stop_reason="max_steps")])

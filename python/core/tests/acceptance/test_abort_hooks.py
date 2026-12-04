# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/acceptance/abort-hooks.test.ts
"""Abort during hooks and output validation (regression lugos-yfo)."""

import asyncio
from typing import Literal

from lugos.core import (
    AbortController,
    AgentEvent,
    AssistantMessage,
    Budget,
    Decision,
    Invalid,
    JsonValue,
    Middleware,
    OutputSchema,
    RunFinished,
    RunHandle,
    StepContext,
    ToolCall,
    ToolContext,
    ToolResult,
    Valid,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.scripted_model import (
    FixedClock,
    ScriptedModel,
    SequentialIds,
    text_turn,
    tool,
    tool_turn,
)


async def events_after_abort(
    run: RunHandle, entered: asyncio.Event, controller: AbortController
) -> list[AgentEvent] | Literal["hung"]:
    """Return the run's events, or `hung` when it has not ended 500 ms after the abort."""
    seen: list[AgentEvent] = []

    async def consume() -> list[AgentEvent]:
        async for event in run:
            seen.append(event)
        return seen

    done = asyncio.ensure_future(consume())
    await entered.wait()
    controller.abort()
    finished, _ = await asyncio.wait({done}, timeout=0.5)
    if not finished:
        done.cancel()
        return "hung"
    return done.result()


def lookup_execute(_input: object, _ctx: ToolContext) -> JsonValue:
    """Return `found`."""
    return "found"


def hanging_middleware(name: str) -> tuple[Middleware, asyncio.Event]:
    """Return middleware whose `name` hook never settles, and an event set once it is called."""
    entered = asyncio.Event()

    def hang() -> "asyncio.Future[Decision]":
        entered.set()
        return asyncio.get_running_loop().create_future()

    def before_model(_ctx: StepContext) -> "asyncio.Future[Decision]":
        return hang()

    def after_model(_ctx: StepContext, _reply: AssistantMessage) -> "asyncio.Future[Decision]":
        return hang()

    def before_tool(_ctx: StepContext, _call: ToolCall) -> "asyncio.Future[Decision]":
        return hang()

    def after_tool(
        _ctx: StepContext, _call: ToolCall, _result: ToolResult
    ) -> "asyncio.Future[Decision]":
        return hang()

    middleware = {
        "beforeModel": Middleware(before_model=before_model),
        "afterModel": Middleware(after_model=after_model),
        "beforeTool": Middleware(before_tool=before_tool),
        "afterTool": Middleware(after_tool=after_tool),
    }[name]
    return middleware, entered


class AbortHooksTest(OfflineAsyncTestCase):
    """Abort during hooks and output validation (regression lugos-yfo)."""

    async def test_hook_never_settles(self) -> None:
        """given a ${name} hook that never settles, when the signal fires, then the run ends with
        aborted at once
        """
        for name in ("beforeModel", "afterModel", "beforeTool", "afterTool"):
            with self.subTest(name=name):
                middleware, entered = hanging_middleware(name)
                controller = AbortController()
                agent = define_agent(
                    name="hooked",
                    model=ScriptedModel([tool_turn([("c1", "lookup", "{}")]), text_turn(["done"])]),
                    tools=[tool("lookup", lookup_execute)],
                    middleware=[middleware],
                    budget=Budget(max_steps=3),
                    clock=FixedClock(),
                    ids=SequentialIds(),
                )

                events = await events_after_abort(
                    agent.run("go", signal=controller.signal), entered, controller
                )

                self.assertNotEqual(events, "hung")
                assert isinstance(events, list)
                self.assertIn(RunFinished(stop_reason="aborted"), events)

    async def test_output_validator_never_settles(self) -> None:
        """given an output validator that never settles, when the signal fires, then the run ends
        with aborted at once
        """
        entered = asyncio.Event()

        def validate(_value: JsonValue) -> "asyncio.Future[Valid[JsonValue] | Invalid]":
            entered.set()
            return asyncio.get_running_loop().create_future()

        controller = AbortController()
        agent = define_agent(
            name="structured",
            model=ScriptedModel([text_turn(['{"ok":true}'])]),
            output=OutputSchema(schema={"type": "object"}, validate=validate),
            budget=Budget(max_steps=1),
            clock=FixedClock(),
            ids=SequentialIds(),
        )

        events = await events_after_abort(
            agent.run("go", signal=controller.signal), entered, controller
        )

        self.assertNotEqual(events, "hung")
        assert isinstance(events, list)
        self.assertIn(RunFinished(stop_reason="aborted"), events)

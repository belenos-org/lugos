# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Python idioms of a run: abort without cancelling tools, task cancellation, validators."""

import asyncio
import gc
from collections.abc import AsyncIterator

from lugos.core import (
    AbortController,
    AbortSignal,
    Agent,
    AgentEvent,
    Budget,
    Invalid,
    Issue,
    JsonValue,
    ModelRequest,
    ModelStreamPart,
    RunFinished,
    TextDeltaPart,
    Tool,
    ToolCalled,
    ToolContext,
    ToolResult,
    ToolResultReported,
    Valid,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.scripted_model import (
    FixedClock,
    ScriptedModel,
    SequentialIds,
    collect,
    text_turn,
    tool_turn,
)


class Gate:
    """A tool that starts, then settles only when the test opens its gate."""

    def __init__(self) -> None:
        """Start closed."""
        loop = asyncio.get_running_loop()
        self.started: asyncio.Future[AbortSignal] = loop.create_future()
        self.gate: asyncio.Future[str] = loop.create_future()
        self.outcome = "running"

    async def execute(self, _input: object, ctx: ToolContext) -> str:
        """Wait for the gate, whatever the signal does."""
        self.started.set_result(ctx.signal)
        try:
            value = await self.gate
        except asyncio.CancelledError:
            self.outcome = "cancelled"
            raise
        self.outcome = "settled"
        return value

    def tool(self) -> Tool[object]:
        """Return the tool."""
        return Tool(
            name="slow",
            description="Settles when told.",
            input_schema={"type": "object"},
            effect="read",
            execute=self.execute,
        )


class HungModel:
    """A model whose stream ignores its signal and waits until its task is cancelled."""

    id = "test:hung"

    def __init__(self) -> None:
        """Start before any model call."""
        self.started: asyncio.Future[None] = asyncio.get_running_loop().create_future()
        self.outcome = "running"

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Wait forever, then fail, so that a task left running would report its exception."""
        self.started.set_result(None)
        try:
            await asyncio.sleep(3600)
        except asyncio.CancelledError:
            self.outcome = "cancelled"
            raise
        raise RuntimeError("never cancelled")
        yield TextDeltaPart(delta="")


def agent(tools: list[Tool[object]]) -> Agent:
    """Return an agent whose model calls `slow`, then answers."""
    return define_agent(
        name="a",
        model=ScriptedModel([tool_turn([("c1", "slow", "{}")]), text_turn(["done"])]),
        tools=tools,
        budget=Budget(max_steps=2),
        clock=FixedClock(),
        ids=SequentialIds(),
    )


class AbortAtOnceTest(OfflineAsyncTestCase):
    """FR-LANG18 for the runtime."""

    async def test_abort_does_not_cancel_tools(self) -> None:
        """FR-LANG18: given a tool that ignores its signal, when an AbortController's abort fires,
        then the tools' signal fires and the run ends with run.finished aborted at once, even with
        a tool that never settles, while a running tool's task is not cancelled and its late result
        is discarded
        """
        gate = Gate()
        controller = AbortController()
        run = agent([gate.tool()]).run("Go", signal=controller.signal)
        events = asyncio.ensure_future(collect(run))
        signal = await gate.started

        controller.abort()
        seen = await asyncio.wait_for(events, 1)

        self.assertTrue(signal.aborted)
        self.assertEqual(seen[-1], RunFinished(stop_reason="aborted"))
        self.assertEqual((await run.result).stop_reason, "aborted")
        self.assertEqual(gate.outcome, "running")
        gate.gate.set_result("late")
        for _ in range(3):
            await asyncio.sleep(0)
        self.assertEqual(gate.outcome, "settled")
        self.assertFalse(any(isinstance(event, ToolResultReported) for event in seen))

    async def test_cancelling_the_consumer(self) -> None:
        """FR-LANG18: given a run consumed by a task, when that task is cancelled, then
        cancelling the consumer's task raises CancelledError to the consumer and fires the tools'
        signal
        """
        gate = Gate()
        run = agent([gate.tool()]).run("Go")
        seen: list[AgentEvent] = []

        async def consume() -> None:
            async for event in run:
                seen.append(event)

        consumer = asyncio.ensure_future(consume())
        signal = await gate.started
        consumer.cancel()

        with self.assertRaises(asyncio.CancelledError):
            await consumer
        self.assertTrue(signal.aborted)
        self.assertEqual(gate.outcome, "running")
        self.assertIsInstance(seen[-1], ToolCalled)
        gate.gate.set_result("late")

        # Likewise for a task that awaits the result.
        awaited = Gate()
        run = agent([awaited.tool()]).run("Go")

        async def settle() -> None:
            await run.result

        consumer = asyncio.ensure_future(settle())
        signal = await awaited.started
        consumer.cancel()

        with self.assertRaises(asyncio.CancelledError):
            await consumer
        self.assertTrue(signal.aborted)
        awaited.gate.set_result("late")

    async def test_cancelling_the_consumer_mid_model_call(self) -> None:
        """Given a model that ignores its signal, when the consumer's task is cancelled mid model
        call, then the task awaiting the model's stream is cancelled, as on abort, and the loop
        reports no exception
        """
        hung = HungModel()
        run = define_agent(
            name="a",
            model=hung,
            budget=Budget(max_steps=1),
            clock=FixedClock(),
            ids=SequentialIds(),
        ).run("Go")
        reported: list[dict[str, object]] = []
        asyncio.get_running_loop().set_exception_handler(lambda _loop, ctx: reported.append(ctx))

        consumer = asyncio.ensure_future(collect(run))
        await hung.started
        consumer.cancel()

        with self.assertRaises(asyncio.CancelledError):
            await consumer
        for _ in range(3):
            await asyncio.sleep(0)
        self.assertEqual(hung.outcome, "cancelled")
        gc.collect()
        self.assertEqual(reported, [])

    async def test_hand_written_validator(self) -> None:
        """FR-LANG18: given a hand-written Validator returning Invalid, when the model calls the
        tool, then the tool result is the reference's for a failing Standard Schema validator
        """
        ran: list[object] = []

        def check(value: JsonValue) -> Valid[int] | Invalid:
            if isinstance(value, dict) and type(value.get("n")) is int:
                return Valid(value=1)
            return Invalid(issues=(Issue(message="n must be a number", path=("n",)),))

        strict = Tool(
            name="slow",
            description="Needs a number.",
            input_schema={"type": "object"},
            effect="read",
            validate=check,
            execute=lambda n, _ctx: ran.append(n),
        )
        run = define_agent(
            name="a",
            model=ScriptedModel([tool_turn([("c4", "slow", '{"n":"x"}')]), text_turn(["Sorry."])]),
            tools=[strict],
            budget=Budget(max_steps=2),
            clock=FixedClock(),
            ids=SequentialIds(),
        ).run("Go")
        events = await collect(run)

        # The reference's expectation in tool-loop.test.ts (FR-T3), for the same validator message.
        expected: JsonValue = {
            "code": "input_invalid",
            "message": "Invalid input: n must be a number",
        }
        self.assertIn(
            ToolResultReported(
                result=ToolResult(call_id="c4", name="slow", kind="error", output=expected)
            ),
            events,
        )
        self.assertEqual(ran, [])

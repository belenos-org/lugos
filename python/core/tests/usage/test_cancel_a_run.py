# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/usage/cancel-a-run.test.ts
"""Cancel a run.

Task: cancel a run when the user leaves: abort its signal, or stop reading its events.
Guide: docs/guides/core.md, "The steps" (7, cancellation) and "Failure cases" (aborted).
"""

import asyncio
from collections.abc import AsyncIterator
from contextlib import aclosing
from typing import Never

from lugos.core import (
    AbortController,
    AbortError,
    AbortSignal,
    Agent,
    AgentEvent,
    Budget,
    FinishPart,
    FinishReason,
    JsonValue,
    LugosError,
    Middleware,
    ModelRequest,
    ModelStreamPart,
    OutputSchema,
    ReportedUsage,
    RunFinished,
    RunResult,
    TextDelta,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolMessage,
    Usage,
    UsageReported,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase


def never() -> "asyncio.Future[Never]":
    """Return an awaitable that never settles."""
    return asyncio.get_running_loop().create_future()


def stuck(*_args: object) -> "asyncio.Future[Never]":
    """Never answer, e.g. a policy service that never answers."""
    return never()


class IgnoringModel:
    """Streams one delta, then never ends: this port ignores its signal."""

    id = "test:slow"

    def __init__(self) -> None:
        """Record every signal."""
        self.signals: list[AbortSignal] = []

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Yield a delta, then wait forever."""
        self.signals.append(signal)
        yield TextDeltaPart(delta="Let me think")
        await never()


class HonouringModel:
    """Streams one delta while a slow answer is on its way; stops that work on abort."""

    id = "test:honouring"

    def __init__(self) -> None:
        """Nothing is pending yet."""
        self.pending = False
        self._watchers: list[asyncio.Future[None]] = []

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Yield a delta, then wait for the slow answer or the abort."""
        loop = asyncio.get_running_loop()
        answer: asyncio.Future[None] = loop.create_future()
        timer = loop.call_later(60, answer.set_result, None)  # a slow answer, on its way
        self.pending = True

        async def stop_on_abort() -> None:
            await signal.wait()
            timer.cancel()
            self.pending = False
            if not answer.done():
                answer.set_result(None)

        self._watchers.append(asyncio.ensure_future(stop_on_abort()))
        yield TextDeltaPart(delta="Let me think")
        await answer


class CancelARunTest(OfflineAsyncTestCase):
    """Cancel a run."""

    async def test_abort_during_a_model_stream(self) -> None:
        """given a model stream in flight, when the caller aborts the signal, then the model sees
        the abort and the run ends with aborted at once, without waiting for a port that ignores
        its signal; the model call is still charged, and a port that honours its signal stops its
        own work
        """
        model = IgnoringModel()
        agent = define_agent(name="slow", model=model, budget=Budget(max_steps=1))
        leave = AbortController()

        run = agent.run("Hi", signal=leave.signal)
        events: list[AgentEvent] = []
        async for event in run:
            events.append(event)
            if isinstance(event, TextDelta):
                leave.abort()

        self.assertTrue(model.signals[0].aborted)
        # Without a reason, abort() gives the signal an AbortError.
        self.assertIsInstance(model.signals[0].reason, AbortError)
        charged, finished = events[-2:]
        assert isinstance(charged, UsageReported)
        self.assertTrue(charged.usage.estimated)
        self.assertEqual(finished, RunFinished(stop_reason="aborted"))
        self.assertEqual((await run.result).stop_reason, "aborted")

        # The run does not wait for a port that ignores its signal, but it cannot stop the port's
        # own work: a pending timer or socket in that port lives on. A port honours its signal
        # instead: it stops its work on abort.
        honouring = HonouringModel()
        polite = AbortController()
        second = define_agent(name="slow", model=honouring, budget=Budget(max_steps=1)).run(
            "Hi", signal=polite.signal
        )
        async for event in second:
            if isinstance(event, TextDelta):
                self.assertTrue(honouring.pending)
                polite.abort()
        self.assertEqual((await second.result).stop_reason, "aborted")
        self.assertFalse(honouring.pending)  # the port's timer is cleared: nothing is left running

    async def test_abort_during_a_tool_call(self) -> None:
        """given a tool that ignores its signal, when the caller aborts during the tool call, then
        the run ends with aborted without waiting for the tool
        """
        started = asyncio.Event()
        tool_signals: list[AbortSignal] = []

        async def execute(_input: object, ctx: ToolContext) -> None:
            tool_signals.append(ctx.signal)
            started.set()
            await never()

        stubborn = Tool[object](
            name="report",
            description="Build a long report.",
            input_schema={"type": "object"},
            effect="read",
            execute=execute,
        )

        class Model:
            id = "test:scripted"

            async def stream(
                self, request: ModelRequest, signal: AbortSignal
            ) -> AsyncIterator[ModelStreamPart]:
                yield ToolCall(call_id="c1", name="report", input="{}")
                yield FinishPart(
                    finish_reason=FinishReason(unified="tool-calls"),
                    usage=ReportedUsage(input_tokens=5, output_tokens=5),
                )

        agent = define_agent(
            name="reporter", model=Model(), tools=[stubborn], budget=Budget(max_steps=2)
        )
        leave = AbortController()

        result = agent.run("Report.", signal=leave.signal).result
        await started.wait()
        leave.abort()

        self.assertEqual((await result).stop_reason, "aborted")
        self.assertTrue(tool_signals[0].aborted)

    async def test_a_consumer_that_breaks_early(self) -> None:
        """given a consumer that breaks out of the events before reading result, when it breaks
        during a long model stream, then the run is aborted: the model sees its signal, its stream
        is closed, and result ends with aborted
        """
        signals: list[AbortSignal] = []
        closed = False

        class Model:
            id = "test:long"

            async def stream(
                self, request: ModelRequest, signal: AbortSignal
            ) -> AsyncIterator[ModelStreamPart]:
                nonlocal closed
                signals.append(signal)
                try:
                    for _ in range(1000):
                        yield TextDeltaPart(delta="more ")
                    yield FinishPart(finish_reason=FinishReason(unified="stop"))
                finally:
                    closed = True  # a real adapter releases its HTTP connection here

        agent = define_agent(name="chat", model=Model(), budget=Budget(max_steps=1))

        run = agent.run("Hi")
        # In Python, leaving an `async for` does not close the iterator: `aclosing` does.
        async with aclosing(aiter(run)) as events:
            async for event in events:
                if isinstance(event, TextDelta):
                    break

        self.assertTrue(closed)
        self.assertTrue(signals[0].aborted)
        self.assertEqual((await run.result).stop_reason, "aborted")

    async def test_a_consumer_that_breaks_at_the_end(self) -> None:
        """given a consumer that breaks out at the terminal event, when it breaks, then nothing is
        aborted and result holds the answer
        """
        signals: list[AbortSignal] = []

        class Model:
            id = "test:scripted"

            async def stream(
                self, request: ModelRequest, signal: AbortSignal
            ) -> AsyncIterator[ModelStreamPart]:
                signals.append(signal)
                yield TextDeltaPart(delta="Hello.")
                yield FinishPart(
                    finish_reason=FinishReason(unified="stop"),
                    usage=ReportedUsage(input_tokens=3, output_tokens=2),
                )

        run = define_agent(name="chat", model=Model(), budget=Budget(max_steps=1)).run("Hi")

        async with aclosing(aiter(run)) as events:
            async for event in events:
                if isinstance(event, RunFinished):
                    break

        self.assertFalse(signals[0].aborted)
        self.assertEqual(
            await run.result,
            RunResult(
                stop_reason="end",
                output="Hello.",
                usage=Usage(input_tokens=3, output_tokens=2),
            ),
        )

    async def test_a_hook_or_validator_that_never_settles(self) -> None:
        """given a middleware hook or an output validator that never settles, when the caller
        aborts while it waits, then the run ends with aborted at once, without waiting for it
        """
        lookup = Tool[object](
            name="lookup",
            description="Look something up.",
            input_schema={"type": "object"},
            effect="read",
            execute=lambda _input, _ctx: "found",
        )

        class ToolThenText:
            id = "test:scripted"

            async def stream(
                self, request: ModelRequest, signal: AbortSignal
            ) -> AsyncIterator[ModelStreamPart]:
                called = any(isinstance(message, ToolMessage) for message in request.messages)
                if not called:
                    yield ToolCall(call_id="c1", name="lookup", input="{}")
                else:
                    yield TextDeltaPart(delta='{"ok":true}')
                yield FinishPart(
                    finish_reason=FinishReason(unified="stop" if called else "tool-calls"),
                    usage=ReportedUsage(input_tokens=1, output_tokens=1),
                )

        def stuck_validator(_value: JsonValue) -> "asyncio.Future[Never]":
            return never()

        waiting = [
            Middleware(before_model=stuck),
            Middleware(after_model=stuck),
            Middleware(before_tool=stuck),
            Middleware(after_tool=stuck),
        ]
        agents: list[Agent] = [
            *(
                define_agent(
                    name="hooked",
                    model=ToolThenText(),
                    tools=[lookup],
                    middleware=[middleware],
                    budget=Budget(max_steps=3),
                )
                for middleware in waiting
            ),
            define_agent(
                name="validated",
                model=ToolThenText(),
                tools=[lookup],
                output=OutputSchema(schema={"type": "object"}, validate=stuck_validator),
                budget=Budget(max_steps=3),
            ),
        ]

        for agent in agents:
            leave = AbortController()
            result = agent.run("Go.", signal=leave.signal).result
            await asyncio.sleep(0.005)  # the run is now waiting
            leave.abort()
            # A run that waited for the stuck hook would never settle: give up after 500 ms.
            done, _ = await asyncio.wait({result}, timeout=0.5)
            self.assertIn(result, done, "hung")
            self.assertEqual(result.result().stop_reason, "aborted")

    async def test_a_run_has_one_consumer(self) -> None:
        """given a run handle, when it is iterated twice, or iterated after result drained it,
        then the second consumer gets LugosError run_consumed: a run has one consumer
        """

        class Model:
            id = "test:scripted"

            async def stream(
                self, request: ModelRequest, signal: AbortSignal
            ) -> AsyncIterator[ModelStreamPart]:
                yield TextDeltaPart(delta="Hello.")
                yield FinishPart(
                    finish_reason=FinishReason(unified="stop"),
                    usage=ReportedUsage(input_tokens=3, output_tokens=2),
                )

        agent = define_agent(name="chat", model=Model(), budget=Budget(max_steps=1))

        iterated = agent.run("Hi")
        aiter(iterated)
        with self.assertRaises(LugosError) as second:
            aiter(iterated)
        self.assertEqual(second.exception.code, "run_consumed")

        drained = agent.run("Hi")
        self.assertEqual((await drained.result).output, "Hello.")
        with self.assertRaises(LugosError) as again:
            aiter(drained)
        self.assertEqual(again.exception.code, "run_consumed")

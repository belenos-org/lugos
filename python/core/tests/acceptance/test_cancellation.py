# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/acceptance/cancellation.test.ts
"""Cancellation and errors."""

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable

from lugos.core import (
    AbortController,
    AbortSignal,
    Agent,
    AgentEvent,
    Budget,
    Deny,
    ErrorPart,
    Interrupt,
    Middleware,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    RunFailed,
    RunFinished,
    RunHandle,
    RunStarted,
    SerializableError,
    StepContext,
    TextDelta,
    TextDeltaPart,
    Tool,
    ToolContext,
    ToolResultReported,
    define_agent,
    event_to_json,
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


def terminal(event: AgentEvent) -> bool:
    """Whether the event ends a run."""
    return isinstance(event, (RunFinished, RunFailed))


class StallingModel:
    """Streams one delta, then waits for its signal and raises the signal's reason."""

    id = "test:stalling"

    def __init__(self) -> None:
        """Record every signal."""
        self.signals: list[AbortSignal] = []

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Yield `Hel`, then wait for the abort."""
        self.signals.append(signal)
        yield TextDeltaPart(delta="Hel")
        await signal.wait()
        signal.throw_if_aborted()


Settle = Callable[[AbortSignal], Awaitable[object]]


async def abort_during_tool(
    settle: Settle, after_abort: Callable[[], None] = lambda: None
) -> tuple[list[AgentEvent], AbortSignal, ScriptedModel]:
    """Run `stuck` in step 1, abort once it started, and return every event of the run."""
    controller = AbortController()
    started: asyncio.Future[AbortSignal] = asyncio.get_running_loop().create_future()

    async def execute(_input: object, ctx: ToolContext) -> object:
        started.set_result(ctx.signal)
        return await settle(ctx.signal)

    stuck = Tool[object](
        name="stuck",
        description="Never looks at its signal.",
        input_schema={"type": "object"},
        effect="read",
        execute=execute,
    )
    model = ScriptedModel([tool_turn([("c1", "stuck", "{}")]), text_turn(["never"])])
    agent = define_agent(
        name="a",
        model=model,
        tools=[stuck],
        budget=Budget(max_steps=2),
        clock=FixedClock(),
        ids=SequentialIds(),
    )
    events = asyncio.ensure_future(collect(agent.run("Go", signal=controller.signal)))
    signal = await started
    controller.abort()
    after_abort()
    return await events, signal, model


async def abort_during_stream() -> list[AgentEvent]:
    """Abort a run once its model streamed a delta, and return every event of the run."""
    controller = AbortController()
    agent = define_agent(
        name="a",
        model=StallingModel(),
        budget=Budget(max_steps=1),
        clock=FixedClock(),
        ids=SequentialIds(),
    )
    events: list[AgentEvent] = []
    async for event in agent.run("Go", signal=controller.signal):
        events.append(event)
        if isinstance(event, TextDelta):
            controller.abort(RuntimeError("the user left"))
    return events


def never(_signal: AbortSignal) -> Awaitable[object]:
    """Return an awaitable that never settles."""
    return asyncio.get_running_loop().create_future()


class CancellationTest(OfflineAsyncTestCase):
    """Cancellation and errors."""

    async def test_abort_ends_the_run_at_once(self) -> None:
        """FR-X1: given an abort during a model stream, during a tool (including one that ignores
        its signal), or before run, when the signal fires, then the model or tool signal is
        aborted and the run ends with aborted at once, with nothing after it, and with a signal
        aborted before run the model is never called
        """
        # During a model stream, with a reason that is not an AbortError.
        controller = AbortController()
        model = StallingModel()
        agent = define_agent(
            name="a",
            model=model,
            budget=Budget(max_steps=1),
            clock=FixedClock(),
            ids=SequentialIds(),
        )
        run = agent.run("Go", signal=controller.signal)
        streamed: list[AgentEvent] = []
        async for event in run:
            streamed.append(event)
            if isinstance(event, TextDelta):
                controller.abort(RuntimeError("the user left"))
        self.assertTrue(model.signals[0].aborted)
        self.assertEqual(
            [event_to_json(event)["type"] for event in streamed],
            ["run.started", "step.started", "text.delta", "usage", "run.finished"],
        )
        self.assertEqual(streamed[-1], RunFinished(stop_reason="aborted"))
        self.assertIsNone((await run.result).error)

        # During a tool that ignores its signal and settles right after the abort: the result is
        # late.
        late: asyncio.Future[str] = asyncio.get_running_loop().create_future()
        events, signal, used = await abort_during_tool(
            lambda _signal: late, lambda: late.set_result("late")
        )
        self.assertTrue(signal.aborted)
        self.assertEqual(events[-1], RunFinished(stop_reason="aborted"))
        self.assertFalse(any(isinstance(event, ToolResultReported) for event in events))
        self.assertEqual(len(used.requests), 1)

        # During a tool that never settles: the run does not wait for it.
        events, _, _ = await abort_during_tool(never)
        self.assertEqual(events[-1], RunFinished(stop_reason="aborted"))

        # During a tool that honours its signal by raising.
        async def honour(signal: AbortSignal) -> object:
            await signal.wait()
            signal.throw_if_aborted()

        events, _, _ = await abort_during_tool(honour)
        self.assertEqual(
            [event for event in events if terminal(event)], [RunFinished(stop_reason="aborted")]
        )

        # Before run.
        before = AbortController()
        before.abort()
        unused = ScriptedModel([text_turn(["never"])])
        events = await collect(
            define_agent(
                name="a",
                model=unused,
                budget=Budget(max_steps=1),
                clock=FixedClock(),
                ids=SequentialIds(),
            ).run("Go", signal=before.signal)
        )
        self.assertEqual(len(unused.requests), 0)
        self.assertEqual(
            events,
            [
                RunStarted(run_id="id-1", agent="a", model="test:scripted"),
                RunFinished(stop_reason="aborted"),
            ],
        )

    async def test_deaf_model(self) -> None:
        """FR-X1: given an abort during a model stream whose port ignores its signal, when the
        signal fires, then the run ends with aborted at once and the model call is charged
        """
        resume: asyncio.Future[None] = asyncio.get_running_loop().create_future()
        closed: asyncio.Future[None] = asyncio.get_running_loop().create_future()

        class Deaf:
            id = "test:deaf"

            async def stream(
                self, request: ModelRequest, signal: AbortSignal
            ) -> AsyncIterator[ModelStreamPart]:
                try:
                    yield TextDeltaPart(delta="Hel")
                    await asyncio.shield(resume)
                    yield TextDeltaPart(delta="lo")
                finally:
                    closed.set_result(None)

        controller = AbortController()
        agent = define_agent(
            name="a",
            model=Deaf(),
            budget=Budget(max_steps=1),
            clock=FixedClock(),
            ids=SequentialIds(),
        )
        run = agent.run("Go", signal=controller.signal)
        events: list[AgentEvent] = []

        async def drain() -> str:
            async for event in run:
                events.append(event)
                if isinstance(event, TextDelta):
                    controller.abort()
            return "ended"

        drained = asyncio.ensure_future(drain())
        # Only immediate callbacks separate the abort from the end of the run; a timer comes after.
        timer = asyncio.ensure_future(asyncio.sleep(0.05, "stuck"))
        done, _ = await asyncio.wait((drained, timer), return_when=asyncio.FIRST_COMPLETED)
        outcome = next(iter(done)).result()
        resume.set_result(None)
        await drained
        await closed
        self.assertEqual(outcome, "ended")
        self.assertEqual(
            [event_to_json(event)["type"] for event in events],
            ["run.started", "step.started", "text.delta", "usage", "run.finished"],
        )
        self.assertEqual(events[-1], RunFinished(stop_reason="aborted"))

    async def test_model_failure(self) -> None:
        """FR-X2: given the model stream fails, when the run handles it, then run.error is emitted
        with a serializable { name, message, code? }
        """

        class ProviderError(Exception):
            def __init__(self) -> None:
                super().__init__("upstream is down")
                self.code = "provider_error"
                self.status = 503

        class MidStream:
            id = "test:failing"

            async def stream(
                self, request: ModelRequest, signal: AbortSignal
            ) -> AsyncIterator[ModelStreamPart]:
                yield TextDeltaPart(delta="Hel")
                raise ProviderError

        thrown = await collect(
            define_agent(
                name="a",
                model=MidStream(),
                budget=Budget(max_steps=1),
                clock=FixedClock(),
                ids=SequentialIds(),
            ).run("Go")
        )
        error = SerializableError(
            name="ProviderError", message="upstream is down", code="provider_error"
        )
        self.assertEqual(thrown[-1], RunFailed(error=error))
        self.assertEqual(
            event_to_json(thrown[-1]),
            {
                "type": "run.error",
                "error": {
                    "name": "ProviderError",
                    "message": "upstream is down",
                    "code": "provider_error",
                },
            },
        )

        class NotAnError:
            id = "test:odd"

            def stream(
                self, request: ModelRequest, signal: AbortSignal
            ) -> AsyncIterator[ModelStreamPart]:
                raise ConnectionResetError("socket hang up")

        odd = (
            await define_agent(name="a", model=NotAnError(), budget=Budget(max_steps=1))
            .run("Go")
            .result
        )
        # Divergence D-1: the name is the host's exception's.
        self.assertEqual(
            odd.error, SerializableError(name="ConnectionResetError", message="socket hang up")
        )
        self.assertIsNone(odd.stop_reason)

        error_part = ScriptedModel([[ErrorPart(error=ProviderError())]])
        from_part = (
            await define_agent(name="a", model=error_part, budget=Budget(max_steps=1))
            .run("Go")
            .result
        )
        self.assertEqual(from_part.error, error)

    async def test_one_terminal_event(self) -> None:
        """FR-C2: given any scripted scenario (end, max steps, budget, abort, denial, interrupt or
        model error), when the run completes, then exactly one terminal event is emitted, and it
        is the last one
        """
        look = Tool[object](
            name="look",
            description="Looks.",
            input_schema={"type": "object"},
            effect="read",
            execute=lambda _input, _ctx: "seen",
        )
        look_turn = tool_turn([("c1", "look", "{}")])

        def agent(
            model: ModelPort, max_steps: int = 2, max_output_tokens: int | None = None
        ) -> Agent:
            return define_agent(
                name="a",
                model=model,
                tools=[look],
                budget=Budget(max_steps=max_steps, max_output_tokens=max_output_tokens),
                clock=FixedClock(),
                ids=SequentialIds(),
            )

        def aborted() -> AbortSignal:
            controller = AbortController()
            controller.abort()
            return controller.signal

        def with_hooks(
            middleware: Middleware, model: ModelPort, tools: list[Tool[object]]
        ) -> RunHandle:
            return define_agent(
                name="a",
                model=model,
                tools=tools,
                middleware=[middleware],
                budget=Budget(max_steps=2),
                clock=FixedClock(),
                ids=SequentialIds(),
            ).run("Go")

        def hook_failed(_ctx: StepContext) -> Deny:
            raise RuntimeError("hook failed")

        async def abort_in_tool() -> list[AgentEvent]:
            events, _, _ = await abort_during_tool(never)
            return events

        approved = Tool[object](
            name="look",
            description="Looks.",
            input_schema={"type": "object"},
            effect="read",
            execute=lambda _input, _ctx: "seen",
            needs_approval=True,
        )
        ask = Interrupt(reason="ask")
        scenarios: list[tuple[str, Callable[[], RunHandle | Awaitable[list[AgentEvent]]], str]] = [
            ("end", lambda: agent(ScriptedModel([text_turn(["ok"])])).run("Go"), "end"),
            ("max steps", lambda: agent(ScriptedModel([look_turn]), 1).run("Go"), "max_steps"),
            ("budget", lambda: agent(ScriptedModel([look_turn]), 2, 5).run("Go"), "budget"),
            (
                "abort before run",
                lambda: agent(ScriptedModel([text_turn(["ok"])])).run("Go", signal=aborted()),
                "aborted",
            ),
            ("abort during a model stream", abort_during_stream, "aborted"),
            ("abort during a tool", abort_in_tool, "aborted"),
            (
                "denial",
                lambda: with_hooks(
                    Middleware(before_model=lambda _ctx: Deny(reason="no")),
                    ScriptedModel([text_turn(["ok"])]),
                    [],
                ),
                "denied",
            ),
            (
                "interrupt",
                lambda: with_hooks(Middleware(), ScriptedModel([look_turn]), [approved]),
                "interrupted",
            ),
            (
                "throwing middleware",
                lambda: with_hooks(
                    Middleware(before_model=hook_failed), ScriptedModel([text_turn(["ok"])]), []
                ),
                "error",
            ),
            (
                "interrupt from afterModel",
                lambda: with_hooks(
                    Middleware(after_model=lambda _ctx, _reply: ask),
                    ScriptedModel([text_turn(["ok"])]),
                    [],
                ),
                "error",
            ),
            (
                "interrupt from afterTool",
                lambda: with_hooks(
                    Middleware(after_tool=lambda _ctx, _call, _result: ask),
                    ScriptedModel([look_turn, text_turn(["ok"])]),
                    [look],
                ),
                "error",
            ),
            (
                "model error",
                lambda: agent(ScriptedModel([[ErrorPart(error=RuntimeError("cut"))]])).run("Go"),
                "error",
            ),
        ]
        for name, start, expected in scenarios:
            started = start()
            events = await collect(started) if isinstance(started, RunHandle) else await started
            ends = [event for event in events if terminal(event)]
            last = events[-1]
            reached = last.stop_reason if isinstance(last, RunFinished) else "error"
            self.assertEqual((name, len(ends), reached), (name, 1, expected))
            self.assertTrue(terminal(last), name)

# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The shell's handling of tools, hooks, aborts and the run handle, beyond the ported files."""

import asyncio
from collections.abc import Callable

from lugos.core import (
    AbortController,
    AgentEvent,
    Budget,
    Decision,
    DecisionMade,
    Deny,
    Interrupt,
    Interrupted,
    LugosConfigError,
    LugosError,
    Middleware,
    PartialUsage,
    PrepareContext,
    PreparedRequest,
    Proceed,
    RunFailed,
    RunFinished,
    RunResult,
    RunStarted,
    StepContext,
    StepStarted,
    TextPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolError,
    ToolResult,
    ToolResultReported,
    UserMessage,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.scripted_model import (
    FixedClock,
    ScriptedModel,
    SequentialIds,
    collect,
    text_turn,
    tool,
    tool_turn,
)


def results(events: list[AgentEvent]) -> list[ToolResult]:
    """Return the tool results the events carry."""
    return [event.result for event in events if isinstance(event, ToolResultReported)]


class ToolsTest(OfflineAsyncTestCase):
    """What a tool returns, reports and asks."""

    async def test_returns_and_reports(self) -> None:
        """A ToolError is a coded error result, a value JSON cannot carry fails the call, and the
        usage a tool reports is summed and charged once it settles; a later report is ignored
        """
        reporters: list[Callable[[PartialUsage], None]] = []

        def spend(_input: object, ctx: ToolContext) -> str:
            assert ctx.report_usage is not None
            ctx.report_usage(PartialUsage(input_tokens=1, output_tokens=2))
            ctx.report_usage(PartialUsage(input_tokens=2, estimated=True))
            reporters.append(ctx.report_usage)
            return "spent"

        tools: list[Tool[object]] = [
            tool("coded", lambda _input, _ctx: ToolError(code="tool_timeout", message="slow")),
            tool("odd", lambda _input, _ctx: object()),
            tool("spend", spend),
        ]
        model = ScriptedModel(
            [
                tool_turn([("c1", "coded", "{}"), ("c2", "odd", "{}"), ("c3", "spend", "{}")]),
                text_turn(["ok"]),
            ]
        )
        run = define_agent(
            name="a",
            model=model,
            tools=tools,
            budget=Budget(max_steps=2),
            clock=FixedClock(),
            ids=SequentialIds(),
        ).run("Go")
        events = await collect(run)
        reporters[0](PartialUsage(input_tokens=100))

        self.assertEqual(
            results(events),
            [
                ToolResult(
                    call_id="c1",
                    name="coded",
                    kind="error",
                    output={"code": "tool_timeout", "message": "slow"},
                ),
                ToolResult(
                    call_id="c2",
                    name="odd",
                    kind="error",
                    output={
                        "code": "tool_failed",
                        "message": "TypeError: the tool returned a value JSON cannot carry",
                    },
                ),
                ToolResult(call_id="c3", name="spend", kind="value", output="spent"),
            ],
        )
        usage = (await run.result).usage
        self.assertEqual((usage.input_tokens, usage.output_tokens, usage.estimated), (23, 12, True))

    async def test_approval_predicate(self) -> None:
        """An approval predicate that answers True through an awaitable interrupts the run."""

        async def asks(_input: object, ctx: ToolContext) -> bool:
            return ctx.call_id == "c1"

        send = Tool[object](
            name="send",
            description="Sends.",
            input_schema={"type": "object"},
            effect="external",
            execute=lambda _input, _ctx: "sent",
            needs_approval=asks,
        )
        run = define_agent(
            name="a",
            model=ScriptedModel([tool_turn([("c1", "send", "{}")])]),
            tools=[send],
            budget=Budget(max_steps=2),
            clock=FixedClock(),
            ids=SequentialIds(),
        ).run("Go")
        events = await collect(run)
        interrupted = [event for event in events if isinstance(event, Interrupted)]
        self.assertEqual([event.request.effect for event in interrupted], ["external"])
        self.assertEqual(events[-1], RunFinished(stop_reason="interrupted"))


class HooksTest(OfflineAsyncTestCase):
    """Hooks through the shell."""

    async def test_tool_hooks(self) -> None:
        """Asynchronous beforeTool and afterTool hooks see each tool call of a batch, and a denial
        becomes a denied result
        """
        seen: list[str] = []

        async def before(_ctx: StepContext, call: ToolCall) -> Decision:
            seen.append(f"before {call.call_id}")
            return Deny(reason="no") if call.call_id == "c2" else Proceed()

        def after(_ctx: StepContext, call: ToolCall, _result: ToolResult) -> Decision:
            seen.append(f"after {call.call_id}")
            return Proceed()

        look: Tool[object] = tool("look", lambda _input, _ctx: "seen")
        run = define_agent(
            name="a",
            model=ScriptedModel(
                [tool_turn([("c1", "look", "{}"), ("c2", "look", "{}")]), text_turn(["ok"])]
            ),
            tools=[look],
            middleware=[Middleware(before_tool=before, after_tool=after)],
            budget=Budget(max_steps=2),
            clock=FixedClock(),
            ids=SequentialIds(),
        ).run("Go")
        events = await collect(run)
        self.assertEqual(sorted(seen), ["after c1", "before c1", "before c2"])
        self.assertIn(DecisionMade(hook="beforeTool", decision=Deny(reason="no")), events)
        self.assertEqual([result.kind for result in results(events)], ["value", "denied"])
        self.assertEqual(events[-1], RunFinished(stop_reason="end", output="ok"))

    async def test_prepare_model(self) -> None:
        """prepare_model hooks rewrite the request in turn, with the step and the run's signal;
        middleware without one leaves it as it is
        """
        contexts: list[PrepareContext] = []

        async def note(ctx: PrepareContext, request: PreparedRequest) -> PreparedRequest:
            contexts.append(ctx)
            extra = UserMessage(content=(TextPart(text="Be brief."),))
            return PreparedRequest(messages=(*request.messages, extra), tools=request.tools)

        model = ScriptedModel([text_turn(["ok"])])
        events = await collect(
            define_agent(
                name="a",
                model=model,
                middleware=[Middleware(prepare_model=note), Middleware()],
                budget=Budget(max_steps=1),
                clock=FixedClock(),
                ids=SequentialIds(),
            ).run("Go")
        )
        self.assertEqual(events[-1], RunFinished(stop_reason="end", output="ok"))
        self.assertEqual(
            model.requests[0].messages[-1], UserMessage(content=(TextPart(text="Be brief."),))
        )
        self.assertEqual((contexts[0].step, contexts[0].signal.aborted), (1, False))

    async def test_abort_during_a_hook(self) -> None:
        """An abort while a hook is awaited ends the run at once; the hook is not waited for."""
        controller = AbortController()
        started: asyncio.Future[None] = asyncio.get_running_loop().create_future()

        async def stuck(_ctx: StepContext) -> Decision:
            started.set_result(None)
            await asyncio.get_running_loop().create_future()
            return Proceed()

        model = ScriptedModel([text_turn(["never"])])
        run = define_agent(
            name="a",
            model=model,
            middleware=[Middleware(before_model=stuck)],
            budget=Budget(max_steps=1),
            clock=FixedClock(),
            ids=SequentialIds(),
        ).run("Go", signal=controller.signal)
        events = asyncio.ensure_future(collect(run))
        await started
        controller.abort()
        self.assertEqual((await events)[-1], RunFinished(stop_reason="aborted"))
        self.assertEqual(model.requests, [])

    async def test_finished_with_tools_running(self) -> None:
        """A run that fails while tool calls of its batch still run stops waiting for them."""
        gate: asyncio.Future[str] = asyncio.get_running_loop().create_future()

        async def slow(_input: object, _ctx: ToolContext) -> str:
            return await gate

        tools: list[Tool[object]] = [tool("quick", lambda _input, _ctx: "now"), tool("slow", slow)]
        events = await collect(
            define_agent(
                name="a",
                model=ScriptedModel([tool_turn([("c1", "quick", "{}"), ("c2", "slow", "{}")])]),
                tools=tools,
                middleware=[
                    Middleware(after_tool=lambda _ctx, _call, _result: Interrupt(reason="ask"))
                ],
                budget=Budget(max_steps=2),
                clock=FixedClock(),
                ids=SequentialIds(),
            ).run("Go")
        )
        self.assertIsInstance(events[-1], RunFailed)
        gate.set_result("late")


class RunHandleTest(OfflineAsyncTestCase):
    """The run handle."""

    async def test_abort_between_commands(self) -> None:
        """An abort that fires between two commands ends the run before the next one."""
        controller = AbortController()
        model = ScriptedModel([text_turn(["never"])])
        run = define_agent(
            name="a", model=model, budget=Budget(max_steps=1), ids=SequentialIds()
        ).run("Go", signal=controller.signal)
        events: list[AgentEvent] = []
        async for event in run:
            events.append(event)
            if isinstance(event, StepStarted):
                controller.abort()
        self.assertEqual(
            events,
            [
                RunStarted(run_id="id-1", agent="a", model="test:scripted"),
                StepStarted(step=1),
                RunFinished(stop_reason="aborted"),
            ],
        )
        self.assertEqual(model.requests, [])

    async def test_consumed_once(self) -> None:
        """A run's events are consumed once: a second iteration, or one after result, raises
        run_consumed
        """
        agent = define_agent(
            name="a",
            model=ScriptedModel([text_turn(["ok"]), text_turn(["ok"])]),
            budget=Budget(max_steps=1),
        )
        iterated = agent.run("Go")
        await collect(iterated)
        with self.assertRaises(LugosError) as raised:
            aiter(iterated)
        self.assertEqual(
            (raised.exception.code, str(raised.exception)),
            ("run_consumed", "the run's events were already consumed by iterator"),
        )
        awaited = agent.run("Go")
        self.assertEqual((await awaited.result).output, "ok")
        with self.assertRaisesRegex(LugosError, "consumed by result"):
            aiter(awaited)

    async def test_closed_early(self) -> None:
        """Closing the iteration before the run ended aborts the run and drains it; a result read
        during the iteration waits for its end
        """
        model = ScriptedModel([text_turn(["Hel", "lo"])])
        agent = define_agent(name="a", model=model, budget=Budget(max_steps=1), ids=SequentialIds())
        run = agent.run("Go")
        events = run.__aiter__()
        self.assertIsInstance(await anext(events), RunStarted)
        await events.aclose()
        self.assertEqual((await run.result).stop_reason, "aborted")
        self.assertEqual(model.requests, [])

        whole = agent.run("Go")
        seen: list[AgentEvent] = []
        results: list[asyncio.Future[RunResult]] = []
        async for event in whole:
            seen.append(event)
            if isinstance(event, RunStarted):
                results.append(whole.result)
        self.assertEqual((await results[0]).output, "Hello")
        self.assertEqual(seen[-1], RunFinished(stop_reason="end", output="Hello"))

    async def test_run_configuration(self) -> None:
        """A per-run model must have the agent's model id, and max_parallel_tools must be a
        positive integer
        """
        agent = define_agent(name="a", model=ScriptedModel([]), budget=Budget(max_steps=1))
        with self.assertRaisesRegex(
            LugosConfigError, "a per-run model must have the id test:scripted, not other"
        ):
            agent.run("Go", model=ScriptedModel([], id="other"))
        same = ScriptedModel([text_turn(["mine"])])
        self.assertEqual((await agent.run("Go", model=same).result).output, "mine")
        with self.assertRaisesRegex(
            LugosConfigError, "maxParallelTools must be a positive integer, not 0"
        ):
            define_agent(name="a", model=same, budget=Budget(max_steps=1), max_parallel_tools=0)

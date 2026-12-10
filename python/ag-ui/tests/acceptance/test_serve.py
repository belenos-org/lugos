# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The handler as a `Serve` (ADR 0024, section 3): refusals, disconnects, claim and release.

FR-PRO9, FR-PRO10 (the handler part; the ASGI part is M19 T5's) and FR-PRO22, through the
package's entry point.
"""

import asyncio
from collections.abc import AsyncIterator, Sequence
from typing import NoReturn

from lugos.ag_ui import (
    AguiRequestContext,
    AguiResume,
    AguiStart,
    AguiStartContext,
    Serve,
    agui_handler,
)
from lugos.core import (
    AbortController,
    AgentEvent,
    Approvals,
    Approved,
    Denied,
    HttpResponse,
    Interrupted,
    JsonValue,
    RunFailed,
    RunFinished,
    RunStarted,
    SaveEnd,
    SerializableError,
    SerializedRunState,
    StopEnd,
    ToolContext,
    Usage,
    UsageReported,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.client import (
    FrameReader,
    client_run,
    content_type,
    parse_frames,
    read_text,
    run_body,
    run_request,
    types_of,
    within,
)
from ..support.runs import SavePortDouble, acting, collect, reply, scripted
from ..support.yielding import YieldingAgent, event_type

REFUSAL = "text/plain; charset=utf-8"


def _start(_ctx: AguiStartContext) -> AguiStart:
    return AguiStart(input="Question")


def _resume_body(request_id: str, run_id: str) -> dict[str, JsonValue]:
    entry: JsonValue = {"interruptId": request_id, "status": "resolved", "payload": {}}
    return {**run_body("t1", run_id), "resume": [entry]}


class RefusalsTest(OfflineAsyncTestCase):
    """Refusals before the run are plain HTTP answers; a failure once it runs is RUN_ERROR."""

    async def test_refusals(self) -> None:
        """FR-PRO9: given a body that is not a RunAgentInput (200,000 nested arrays among them),
        resume entries with no resume hook, start returning an HttpResponse 401, a start and a
        resume hook that raise, and an interrupts hook that raises, when the handler serves
        each, then 400 with the reference's text, 400, the 401 as is, 500 with the generic text,
        and a stream that ends RUN_ERROR interrupt_not_recorded; no refusal is an event stream
        """
        signal = AbortController().signal

        async def empty() -> AsyncIterator[bytes]:
            yield b"Who are you?"

        unauthorised = HttpResponse(status=401, headers={"www-authenticate": "x"}, body=empty())

        def refusing(_ctx: AguiStartContext) -> HttpResponse:
            return unauthorised

        def raising(_ctx: object) -> NoReturn:
            raise RuntimeError("SECRET: the policy service is down")

        agent = scripted([]).agent
        plain = agui_handler(agent=agent, start=_start)
        answers: list[tuple[int, str | None, str]] = []
        cases: tuple[tuple[Serve, JsonValue], ...] = (
            (plain, "{"),
            (plain, {"threadId": "", "runId": "r1", "messages": []}),
            (plain, _resume_body("request-1", "r1")),
            (agui_handler(agent=agent, start=raising), run_body("t1", "r1")),
            (agui_handler(agent=agent, start=_start, resume=raising), _resume_body("q", "r1")),
        )
        for handler, body in cases:
            response = await handler(run_request(body), signal)
            answers.append((response.status, content_type(response), await read_text(response)))
        self.assertEqual(
            answers,
            [
                (400, REFUSAL, "The body is not a valid RunAgentInput."),
                (400, REFUSAL, "The body is not a valid RunAgentInput."),
                (400, REFUSAL, "This endpoint does not resume runs."),
                (500, REFUSAL, "The run could not start."),
                (500, REFUSAL, "The run could not start."),
            ],
        )
        deep = await plain(run_request("[" * 200_000), signal)
        self.assertEqual(
            (deep.status, content_type(deep), await read_text(deep)),
            (400, REFUSAL, "The body is not a valid RunAgentInput."),
        )
        refused = await agui_handler(agent=agent, start=refusing)(
            run_request(run_body("t1", "r1")), signal
        )
        self.assertIs(refused, unauthorised)

        def failing(_events: Sequence[Interrupted], _ctx: AguiRequestContext) -> dict[str, str]:
            raise RuntimeError("the approval store is down")

        publish = acting("publish", lambda _input, _ctx: {"published": True})
        interrupting = scripted([reply([], [("c1", "publish")])], tools=[publish]).agent
        handler = agui_handler(agent=interrupting, start=_start, interrupts=failing)
        run = await client_run(handler, run_body("t1", "r1"))
        self.assertEqual(content_type(run.response), "text/event-stream")
        self.assertEqual(
            run.frames[-1],
            {
                "type": "RUN_ERROR",
                "message": "The run failed (interrupt_not_recorded).",
                "code": "interrupt_not_recorded",
                "usage": [{"inputTokens": 10, "outputTokens": 5}],
            },
        )


class DisconnectTest(OfflineAsyncTestCase):
    """A new run stops when its client leaves; a resumed run is detached and finishes."""

    async def test_new_run(self) -> None:
        """FR-PRO10: given a new run whose tool takes time, served by the handler, when the
        client disconnects mid-run (its signal fired, or its body closed), then the run ends
        aborted and its tool sees its signal
        """
        for how in ("signal", "body"):
            self.assertEqual(await self._disconnect(how), (how, "aborted", [True]))

    async def _disconnect(self, how: str) -> tuple[str, str, list[bool]]:
        seen: list[bool] = []
        started = asyncio.Event()
        ended: asyncio.Future[str] = asyncio.get_running_loop().create_future()

        async def slow(_input: JsonValue, ctx: ToolContext) -> JsonValue:
            started.set()
            await ctx.signal.wait()
            seen.append(ctx.signal.aborted)
            return "late"

        def activities(event: AgentEvent) -> None:
            if isinstance(event, RunFinished) and not ended.done():
                ended.set_result(event.stop_reason)

        agent = scripted(
            [reply([], [("c1", "slow")]), reply(["Never."])],
            tools=[acting("slow", slow, effect="read", needs_approval=False)],
        ).agent
        handler = agui_handler(agent=agent, start=_start, activities=activities)
        client = AbortController()
        reader = FrameReader(await handler(run_request(run_body("t1", "r1")), client.signal))
        await within(started.wait(), "the tool call")
        if how == "body":
            await reader.cancel()
        else:
            client.abort()
            frames = await reader.rest()
            self.assertEqual(
                (frames[-1]["type"], frames[-1]["metadata"]),
                ("RUN_FINISHED", {"lugos": {"stopReason": "aborted"}}),
            )
        return how, await within(ended, "the end"), seen

    async def test_resumed_run(self) -> None:
        """FR-PRO10: given a resumed run whose approved tool takes time, served by the handler,
        when the client disconnects while the tool runs (its signal fired, its body closed),
        then the run runs to its end, its tool completes once, its final record is saved, and
        frames after the disconnect are dropped
        """
        log: list[str] = []
        ran: list[bool] = []
        gate = asyncio.Event()
        started = asyncio.Event()

        async def publish(_input: JsonValue, ctx: ToolContext) -> JsonValue:
            started.set()
            await gate.wait()
            ran.append(ctx.signal.aborted)
            return {"published": True}

        first = scripted(
            [reply([], [("c1", "publish")]), reply(["Published."])],
            tools=[acting("publish", publish)],
        )
        events = await collect(
            first.agent.run("Publish.", durable=SavePortDouble(name="first", log=log))
        )
        interrupt = next(event for event in events if isinstance(event, Interrupted))
        durable = SavePortDouble(name="second", log=log)
        ended = asyncio.Event()
        left = asyncio.Event()
        # The events the run gives once the client left: each is mapped to frames.
        after: list[str] = []

        def resume(_ctx: AguiRequestContext) -> AguiResume:
            approvals: Approvals = {interrupt.request.request_id: Approved()}
            return AguiResume(resume=interrupt.state, approvals=approvals, durable=durable)

        def activities(event: AgentEvent) -> None:
            if left.is_set():
                after.append(event_type(event))
            if isinstance(event, RunFinished):
                ended.set()

        handler = agui_handler(
            agent=first.agent, start=_start, resume=resume, activities=activities
        )
        client = AbortController()
        body = _resume_body(interrupt.request.request_id, "r2")
        response = await handler(run_request(body), client.signal)
        reader = FrameReader(response)
        self.assertEqual((await reader.next() or {}).get("type"), "RUN_STARTED")
        await within(started.wait(), "the tool call")
        client.abort()
        await reader.cancel()
        left.set()
        gate.set()
        await within(ended.wait(), "the end of the run")
        self.assertEqual(ran, [False])
        last = durable.saves[-1]
        assert isinstance(last, SaveEnd)
        self.assertEqual(last.end, StopEnd(stop_reason="end", output="Published."))
        # The run went on giving events after the cancel point, and none reached the client.
        self.assertEqual(after[0], "tool.result")
        self.assertEqual(after[-1], "run.finished")
        self.assertEqual(await within(reader.rest(), "the end of the body"), [])


STORED = SerializedRunState(
    version=1,
    run_id="run-1",
    agent="assistant",
    messages=(),
    step=1,
    usage=Usage(input_tokens=10, output_tokens=5),
    pending_tool_calls=(),
    tool_results=(),
    approvals=(),
)
STARTED = RunStarted(run_id="run-1", agent="assistant")
USAGE = UsageReported(usage=Usage(input_tokens=3, output_tokens=0))
REFUSED = RunFailed(
    error=SerializableError(name="LugosError", message="audit_failed", code="audit_failed")
)


class ClaimReleaseTest(OfflineAsyncTestCase):
    """release gives back the claim only when no work can have happened (ADR 0020, section 4)."""

    async def _serve(
        self,
        events: Sequence[AgentEvent],
        approvals: Approvals,
        *,
        raises: bool = False,
        leave: bool = False,
        rejects: bool = False,
    ) -> tuple[list[str], int, str]:
        """Serve a resume of `STORED` whose run yields `events`; return the log and the answer.

        With `leave`, the client disconnects at once and the test waits for the run to end.
        """
        log: list[str] = []
        released = asyncio.Event()

        async def release() -> None:
            log.append("released")
            released.set()
            if rejects:
                raise RuntimeError("the store is down")

        ended = asyncio.Event()

        def activities(event: AgentEvent) -> None:
            if isinstance(event, RunFinished | RunFailed):
                ended.set()

        def resume(_ctx: AguiRequestContext) -> AguiResume:
            return AguiResume(resume=STORED, approvals=approvals, release=release)

        handler = agui_handler(
            agent=YieldingAgent(events, log, raises=raises),
            start=_start,
            resume=resume,
            activities=activities,
        )
        client = AbortController()
        response = await handler(run_request(_resume_body("request-publish", "r2")), client.signal)
        # Marked before any await, so that a release scheduled to run later is logged after it.
        log.append(f"returned {response.status}")
        if leave:
            client.abort()
            await FrameReader(response).cancel()
            await within(ended.wait(), "the end of the run")
            for _ in range(20):
                await asyncio.sleep(0)
            return log, response.status, ""
        text = await read_text(response)
        log.append(f"answered {response.status}")
        return log, response.status, text

    async def test_release(self) -> None:
        """FR-PRO22: given resumes served with release: one emitting only usage between
        run.started and run.error and approving no tool call, one that approved a tool call and
        fails the same way, one whose agent.run raises, a resumed run that approved a tool call
        and whose client disconnects, the first case with its client disconnected, and a release
        that rejects, when the handler serves each, then release runs exactly once, after the
        terminal event, in the first; never in the second; before the 500 in the third; never in
        the fourth, whose run holds its claim until it ends; once in the fifth; and the sixth
        leaves the response unchanged
        """
        denied: Approvals = {"request-publish": Denied()}
        approved: Approvals = {"request-publish": Approved()}
        events = [STARTED, USAGE, REFUSED]
        first = await self._serve(events, denied)
        self.assertEqual(
            first[0],
            ["returned 200", "run.started", "usage", "run.error", "released", "answered 200"],
        )
        self.assertEqual(types_of(parse_frames(first[2])), ["RUN_STARTED", "CUSTOM", "RUN_ERROR"])
        second = await self._serve(events, approved)
        self.assertEqual(
            second[0], ["returned 200", "run.started", "usage", "run.error", "answered 200"]
        )
        third = await self._serve(events, denied, raises=True)
        self.assertEqual(third[:2], (["released", "returned 500", "answered 500"], 500))
        fourth = await self._serve(events, approved, leave=True)
        self.assertEqual(fourth[0], ["returned 200", "run.started", "usage", "run.error"])
        fifth = await self._serve(events, denied, leave=True)
        self.assertEqual(
            fifth[0], ["returned 200", "run.started", "usage", "run.error", "released"]
        )
        sixth = await self._serve(events, denied, rejects=True)
        self.assertEqual(sixth, first)

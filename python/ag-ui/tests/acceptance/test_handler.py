# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/ag-ui/test/acceptance/handler.test.ts
"""The full AG-UI handler (ADR 0006, section 4): FR-AG4, FR-AG6 and FR-AG10.

Through the package's entry point and the support client for every stream; FR-AG5, FR-AG7,
FR-AG8 and FR-AG9 are usage tests. Interrupts expire in 2200, as in the reference, whose client
compares with real time.
"""

import asyncio
import json
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping, Sequence
from typing import Never

from lugos.ag_ui import (
    ActivitySnapshotEvent,
    AguiActivity,
    AguiPending,
    AguiPendingRequest,
    AguiRequestContext,
    AguiResume,
    AguiStart,
    AguiStartContext,
    Serve,
    agui_handler,
)
from lugos.core import (
    AbortController,
    AbortSignal,
    Agent,
    AgentEvent,
    Approvals,
    Approved,
    Decision,
    Interrupt,
    Interrupted,
    JsonValue,
    Middleware,
    ModelRequest,
    ModelStreamPart,
    Proceed,
    RunFinished,
    StepContext,
    Tool,
    ToolCall,
    ToolContext,
    ToolResultReported,
)
from lugos.testing import FakeModel, OfflineAsyncTestCase, fake_model

from ..support.client import (
    Frame,
    FrameReader,
    Log,
    client_run,
    frames_of,
    parse_frames,
    read_into,
    read_text,
    run_body,
    run_request,
    settle,
    types_of,
    within,
)
from ..support.runs import (
    UntilAborted,
    acting,
    agent_over,
    collect,
    reply,
    run_id_of,
    scripted,
    tool,
)

INSTRUCTIONS = "SENTINEL-instructions-0b7d"


def _start(_ctx: AguiStartContext) -> AguiStart:
    return AguiStart(input="Question")


def _published(_input: JsonValue, _ctx: ToolContext) -> JsonValue:
    return {"published": True}


def _publish(execute: Callable[[JsonValue, ToolContext], object] = _published) -> Tool[Never]:
    """Return the `publish` tool: a `write` tool that needs approval."""
    return acting("publish", execute)


def _before_tool(_ctx: StepContext, call: ToolCall) -> Decision:
    return Interrupt(reason="Check the lookup.") if call.name == "lookup" else Proceed()


def _tool_interrupts() -> Agent:
    """Return a run interrupted by an approval and by a `before_tool` interrupt on a read tool."""
    return scripted(
        [reply(["Publishing."], [("call-publish", "publish"), ("call-lookup", "lookup")])],
        instructions=INSTRUCTIONS,
        tools=[_publish(), tool("lookup")],
        middleware=[Middleware(before_tool=_before_tool)],
    ).agent


def _before_model(_ctx: StepContext) -> Decision:
    return Interrupt(reason="Check first.")


def _model_interrupt() -> Agent:
    """Return a run interrupted by `before_model`."""
    return scripted(
        [], instructions=INSTRUCTIONS, middleware=[Middleware(before_model=_before_model)]
    ).agent


def _expiry_of(index: int) -> str:
    return f"2200-01-0{index + 2}T00:00:00.000Z"


def _recorded_for(events: Sequence[Interrupted]) -> dict[str, str]:
    return {event.request.request_id: _expiry_of(index) for index, event in enumerate(events)}


def _approval_activity(event: AgentEvent) -> AguiActivity | None:
    """Return one activity per interrupt event, nothing for the others."""
    if not isinstance(event, Interrupted):
        return None
    request_id = event.request.request_id
    return ActivitySnapshotEvent(
        message_id=f"approval-{request_id}",
        activity_type="lugos-approval",
        content={"requestId": request_id},
        replace=True,
    )


def _last_of(frames: Sequence[Frame]) -> Frame:
    return frames[-1] if frames else {"type": "NONE"}


def _assert_matches(actual: JsonValue | Frame, expected: JsonValue) -> None:
    """Fail unless `actual` matches `expected` as `toMatchObject` does: objects as subsets."""
    if isinstance(expected, dict):
        if not isinstance(actual, Mapping):
            raise AssertionError(f"{actual!r} is not an object like {expected!r}")
        for key, value in expected.items():
            if key not in actual:
                raise AssertionError(f"{key!r} is missing from {actual!r}")
            _assert_matches(actual[key], value)
    elif isinstance(expected, list):
        if not isinstance(actual, list) or len(actual) != len(expected):
            raise AssertionError(f"{actual!r} does not match {expected!r}")
        for item, wanted in zip(actual, expected, strict=True):
            _assert_matches(item, wanted)
    elif actual != expected:
        raise AssertionError(f"{actual!r} != {expected!r}")


async def _first_of(*awaitables: Awaitable[object]) -> None:
    """Wait until the first of `awaitables` completes, as `Promise.race` does."""
    tasks = [asyncio.ensure_future(awaitable) for awaitable in awaitables]
    await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)


class InterruptsTest(OfflineAsyncTestCase):
    """FR-AG4: interrupted runs finish with their interrupts, after the interrupts hook."""

    async def test_fr_ag4(self) -> None:
        """FR-AG4: given a run interrupted by an approval on a write tool and a beforeTool
        interrupt on a read tool with a sentinel in its instructions, a run interrupted by
        beforeModel, a delayed interrupts hook and an activity per interrupt, when they are
        served, then each run finishes with one interrupt per request with its id, reason,
        message, expiry, tool call and effect, no frame is written while the hook runs, the
        activities follow it before RUN_FINISHED, the sentinel is in no frame and the client
        completes both streams
        """
        cases: Sequence[tuple[Callable[[], Agent], str]] = (
            (_tool_interrupts, "tool"),
            (_model_interrupt, "model"),
        )
        for agent, expected in cases:
            with self.subTest(expected):
                await self._interrupts(agent, expected)

    async def _interrupts(self, agent: Callable[[], Agent], expected: str) -> None:
        log: Log = []
        seen: list[Interrupted] = []
        called = asyncio.Event()
        gate = asyncio.Event()

        async def interrupts(
            events: Sequence[Interrupted], _ctx: AguiRequestContext
        ) -> dict[str, str]:
            # The handler writes frames to a queue that the reader drains in its own task: let it
            # read what was written before the hook, so that a frame read between the marks is
            # one written while the hook runs.
            await settle()
            log.append("called")
            called.set()
            await gate.wait()
            seen.extend(events)
            log.append("resolved")
            return _recorded_for(events)

        handler = agui_handler(
            agent=agent(), start=_start, activities=_approval_activity, interrupts=interrupts
        )
        response = await handler(run_request(run_body("t1", "r1")), AbortController().signal)
        reading = asyncio.ensure_future(read_into(FrameReader(response), log))
        await _first_of(called.wait(), reading)
        await settle()
        gate.set()
        await within(reading, "the end of the stream")

        requests = [event.request for event in seen]
        # The core asks `before_tool` before `needs_approval`, so the lookup's request comes first.
        interrupts_json: list[JsonValue] = (
            [
                {
                    "id": requests[0].request_id,
                    "reason": "tool_approval",
                    "message": "Check the lookup.",
                    "toolCallId": "call-lookup",
                    "expiresAt": _expiry_of(0),
                    "metadata": {"lugos": {"effect": "read"}},
                },
                {
                    "id": requests[1].request_id,
                    "reason": "tool_approval",
                    "message": requests[1].reason,
                    "toolCallId": "call-publish",
                    "expiresAt": _expiry_of(1),
                    "metadata": {"lugos": {"effect": "write"}},
                },
            ]
            if expected == "tool"
            else [
                {
                    "id": requests[0].request_id,
                    "reason": "approval",
                    "message": "Check first.",
                    "expiresAt": _expiry_of(0),
                }
            ]
        )
        self.assertEqual(len(requests), len(interrupts_json))
        last = _last_of(frames_of(log))
        _assert_matches(
            last,
            {
                "type": "RUN_FINISHED",
                "threadId": "t1",
                "runId": "r1",
                "metadata": {"lugos": {"stopReason": "interrupted"}},
            },
        )
        self.assertEqual(last.get("outcome"), {"type": "interrupt", "interrupts": interrupts_json})
        called_at = log.index("called")
        self.assertEqual(log.index("resolved"), called_at + 1)
        before = types_of(frames_of(log[:called_at]))
        self.assertNotIn("ACTIVITY_SNAPSHOT", before)
        self.assertNotIn("RUN_FINISHED", before)
        after = frames_of(log[called_at + 2 :])
        self.assertEqual(
            [frame for frame in after if frame["type"] == "ACTIVITY_SNAPSHOT"],
            [
                {
                    "type": "ACTIVITY_SNAPSHOT",
                    "messageId": f"approval-{request.request_id}",
                    "activityType": "lugos-approval",
                    "content": {"requestId": request.request_id},
                    "replace": True,
                }
                for request in requests
            ],
        )
        self.assertIs(after[-1], last)
        self.assertNotIn(INSTRUCTIONS, json.dumps(log))

        async def recorded(
            events: Sequence[Interrupted], _ctx: AguiRequestContext
        ) -> dict[str, str]:
            return _recorded_for(events)

        client = await client_run(
            agui_handler(
                agent=agent(), start=_start, activities=_approval_activity, interrupts=recorded
            ),
            run_body("t1", "r1"),
        )
        _assert_matches(
            client.frames[-1], {"outcome": {"type": "interrupt", "interrupts": interrupts_json}}
        )


class ActivitiesTest(OfflineAsyncTestCase):
    """FR-AG6: an activity follows the event it renders."""

    async def test_fr_ag6(self) -> None:
        """FR-AG6: given an activities function that returns an activity for one tool result and
        nothing for other events, when the run is served, then exactly one ACTIVITY_SNAPSHOT with
        its fields follows that tool result and the client completes
        """
        surface = ActivitySnapshotEvent(
            message_id="a2ui-surface-call-1",
            activity_type="a2ui-surface",
            content={"a2ui_operations": [{"version": "1.0"}]},
            replace=True,
        )

        def activities(event: AgentEvent) -> AguiActivity | None:
            if isinstance(event, ToolResultReported) and event.result.call_id == "call-1":
                return surface
            return None

        def serve() -> Serve:
            agent = scripted(
                [reply([], [("call-1", "render"), ("call-2", "lookup")]), reply(["Done."])],
                tools=[tool("render"), tool("lookup")],
            ).agent
            return agui_handler(agent=agent, start=_start, activities=activities)

        response = await serve()(run_request(run_body("t1", "r1")), AbortController().signal)
        frames = parse_frames(await read_text(response))
        found = [frame for frame in frames if frame["type"] == "ACTIVITY_SNAPSHOT"]
        self.assertEqual(
            found,
            [
                {
                    "type": "ACTIVITY_SNAPSHOT",
                    "messageId": "a2ui-surface-call-1",
                    "activityType": "a2ui-surface",
                    "content": {"a2ui_operations": [{"version": "1.0"}]},
                    "replace": True,
                }
            ],
        )
        result_at = next(
            index
            for index, frame in enumerate(frames)
            if frame["type"] == "TOOL_CALL_RESULT" and frame["toolCallId"] == "call-1"
        )
        self.assertEqual(frames[result_at + 1], found[0])
        client = await client_run(serve(), run_body("t1", "r1"))
        self.assertEqual(client.frames[-1]["type"], "RUN_FINISHED")
        self.assertIn("ACTIVITY_SNAPSHOT", types_of(client.frames))


class _Recording:
    """A scripted model that also records the signal of each model call."""

    def __init__(self, model: FakeModel) -> None:
        """Answer as `model` does."""
        self.model = model
        self.signals: list[AbortSignal] = []

    @property
    def id(self) -> str:
        """The scripted model's id."""
        return self.model.id

    def stream(self, request: ModelRequest, signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
        """Record `signal`, then stream the scripted reply."""
        self.signals.append(signal)
        return self.model.stream(request, signal)


def _resume_body(request_id: str, run_id: str) -> dict[str, JsonValue]:
    entry: JsonValue = {
        "interruptId": request_id,
        "status": "resolved",
        "payload": {"answer": "approved"},
    }
    return {**run_body("t1", run_id), "resume": [entry]}


class AbortsTest(OfflineAsyncTestCase):
    """FR-AG10: new runs stop with their client; resumed runs and the interrupts hook do not."""

    async def test_fr_ag10(self) -> None:
        """FR-AG10: given stub resume hooks returning a stored run with a per-run model and
        context or pending requests, and an interrupts hook waiting on a latch, when new runs are
        aborted by their request or by cancelling their body, a resumed run is aborted both ways,
        and an interrupting run is aborted while the hook waits, then the resumed run uses the
        per-run model and context and reaches its end unaborted, the pending result streams its
        interrupts without a model call, the new runs' model calls are aborted with no later
        call, and the hook runs to completion
        """
        # New runs: aborted by the request's signal, then by cancelling the body.
        for how in ("request", "body"):
            model = UntilAborted()
            ran: list[str] = []

            def lookup(_input: JsonValue, _ctx: ToolContext, ran: list[str] = ran) -> JsonValue:
                ran.append("lookup")
                return None

            handler = agui_handler(
                agent=agent_over(
                    model, tools=[acting("lookup", lookup, effect="read", needs_approval=False)]
                ),
                start=_start,
            )
            request = AbortController()
            frames = FrameReader(await handler(run_request(run_body("t1", "r1")), request.signal))
            log: Log = []
            await read_into(frames, log, "TEXT_MESSAGE_CONTENT")
            if how == "request":
                request.abort()
                await read_into(frames, log)
                _assert_matches(
                    _last_of(frames_of(log)),
                    {
                        "type": "RUN_FINISHED",
                        "outcome": {"type": "cancelled"},
                        "metadata": {"lugos": {"stopReason": "aborted"}},
                    },
                )
            else:
                await frames.cancel()
                await settle()
            self.assertEqual([signal.aborted for signal in model.signals], [True])
            self.assertEqual(ran, [])

        # A resumed run: detached from its request and from its body.
        events = await collect(
            scripted([reply([], [("call-publish", "publish")])], tools=[_publish()]).agent.run(
                "Publish"
            )
        )
        interrupt = next(event for event in events if isinstance(event, Interrupted))
        stored, run_id = interrupt.request, run_id_of(events)

        def resume_with(
            per_run: _Recording,
            ran: list[object],
            on_tool: Callable[[], Awaitable[None]],
            ended: asyncio.Future[str],
        ) -> Serve:
            async def execute(_input: JsonValue, ctx: ToolContext) -> JsonValue:
                ran.append(ctx.context)
                await on_tool()
                return {"published": True}

            def resume(_ctx: AguiRequestContext) -> AguiResume:
                approvals: Approvals = {stored.request_id: Approved()}
                return AguiResume(
                    resume=interrupt.state,
                    approvals=approvals,
                    context={"marker": "CONTEXT-MARKER"},
                    model=per_run,
                )

            def activities(event: AgentEvent) -> None:
                if isinstance(event, RunFinished) and not ended.done():
                    ended.set_result(event.stop_reason)

            return agui_handler(
                agent=agent_over(fake_model([]), tools=[_publish(execute)]),
                start=_start,
                resume=resume,
                activities=activities,
            )

        loop = asyncio.get_running_loop()
        ended: asyncio.Future[str] = loop.create_future()
        per_run = _Recording(fake_model([reply(["Published."])]))
        tool_started = asyncio.Event()
        gate = asyncio.Event()
        ran_with: list[object] = []

        async def hold() -> None:
            tool_started.set()
            await gate.wait()

        aborter = AbortController()
        handler = resume_with(per_run, ran_with, hold, ended)
        frames = FrameReader(
            await handler(run_request(_resume_body(stored.request_id, "r2")), aborter.signal)
        )
        _assert_matches(
            await frames.next(),
            {"type": "RUN_STARTED", "runId": "r2", "metadata": {"lugos": {"runId": run_id}}},
        )
        await within(tool_started.wait(), "the tool call")
        aborter.abort()
        await frames.cancel()
        gate.set()
        self.assertEqual(await within(ended, "the end of the run"), "end")
        self.assertEqual(ran_with, [{"marker": "CONTEXT-MARKER"}])
        self.assertEqual([signal.aborted for signal in per_run.signals], [False])

        # The same resume through the client, whose request is aborted while the tool runs.
        client_abort = AbortController()
        via_client = _Recording(fake_model([reply(["Published."])]))

        async def leave() -> None:
            client_abort.abort()

        read = await client_run(
            resume_with(via_client, [], leave, loop.create_future()),
            _resume_body(stored.request_id, "r3"),
            client_abort.signal,
        )
        _assert_matches(read.frames[-1], {"outcome": {"type": "success"}})
        self.assertEqual(len(via_client.model.requests), 1)

        # Requests still pending: streamed as an interrupt outcome, and nothing runs.
        idle = scripted([])

        def pending() -> Serve:
            def resume(_ctx: AguiRequestContext) -> AguiPending:
                waiting = AguiPendingRequest(request=stored, expires_at="2200-01-02T00:00:00.000Z")
                return AguiPending(pending=[waiting], run_id=run_id)

            return agui_handler(agent=idle.agent, start=_start, resume=resume)

        response = await pending()(
            run_request(_resume_body(stored.request_id, "r4")), AbortController().signal
        )
        pending_frames = parse_frames(await read_text(response))
        interrupts: list[JsonValue] = [
            {
                "id": stored.request_id,
                "reason": "tool_approval",
                "message": stored.reason,
                "toolCallId": "call-publish",
                "expiresAt": "2200-01-02T00:00:00.000Z",
                "metadata": {"lugos": {"effect": "write"}},
            }
        ]
        expected_frames: list[JsonValue] = [
            {
                "type": "RUN_STARTED",
                "threadId": "t1",
                "runId": "r4",
                "metadata": {"lugos": {"runId": run_id}},
            },
            {
                "type": "RUN_FINISHED",
                "outcome": {"type": "interrupt", "interrupts": interrupts},
                "metadata": {"lugos": {"stopReason": "interrupted"}},
            },
        ]
        for frame, wanted in zip(pending_frames, expected_frames, strict=True):
            _assert_matches(frame, wanted)
        self.assertEqual(len(pending_frames), 2)
        pending_read = await client_run(pending(), _resume_body(stored.request_id, "r5"))
        _assert_matches(
            pending_read.frames[-1], {"outcome": {"type": "interrupt", "interrupts": interrupts}}
        )
        self.assertEqual(idle.model.requests, ())

        # A new run that interrupts, aborted while its interrupts hook waits.
        hook: list[str] = []
        called = asyncio.Event()
        recorded = asyncio.Event()

        async def record(events: Sequence[Interrupted], _ctx: AguiRequestContext) -> dict[str, str]:
            hook.append("called")
            called.set()
            await recorded.wait()
            hook.append("completed")
            return _recorded_for(events)

        interrupting = agui_handler(
            agent=scripted([reply([], [("call-publish", "publish")])], tools=[_publish()]).agent,
            start=_start,
            interrupts=record,
        )
        abort_while_recording = AbortController()
        response = await interrupting(
            run_request(run_body("t1", "r6")), abort_while_recording.signal
        )
        log = []
        reading = asyncio.ensure_future(read_into(FrameReader(response), log))
        await _first_of(called.wait(), reading)
        abort_while_recording.abort()
        await settle()
        recorded.set()
        await within(reading, "the end of the stream")
        self.assertEqual(hook, ["called", "completed"])
        _assert_matches(
            _last_of(frames_of(log)),
            {"outcome": {"type": "interrupt", "interrupts": [{"expiresAt": _expiry_of(0)}]}},
        )

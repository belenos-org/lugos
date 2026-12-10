# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/ag-ui/test/acceptance/claim-release.test.ts
"""The claim of a resumed run given back when no work can have happened (ADR 0020, section 4).

FR-FU6 and FR-FU7, through the package's entry point, with test agents whose streams are
scripted, as an audited or durable run gives them, and save port doubles.
"""

import asyncio
import dataclasses
from collections.abc import Awaitable, Callable, Sequence

from lugos.ag_ui import AguiRequestContext, AguiResume, AguiStart, AguiStartContext, agui_handler
from lugos.core import (
    AbortController,
    AgentEvent,
    ApprovalRequest,
    Approvals,
    Approved,
    Denied,
    JsonValue,
    RunFailed,
    RunFinished,
    RunStarted,
    SerializableError,
    SerializedRunState,
    StepStarted,
    TextPart,
    ToolCall,
    ToolResult,
    ToolResultReported,
    Usage,
    UsageReported,
    UserMessage,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.client import parse_frames, read_text, run_body, run_request, types_of
from ..support.runs import SavePortDouble
from ..support.yielding import YieldingAgent, event_type

REQUEST_ID = "request-publish"
RUN_ID = "run-1"
PUBLISH = ToolCall(call_id="call-publish", name="publish", input="{}")

STORED = SerializedRunState(
    version=1,
    run_id=RUN_ID,
    agent="assistant",
    messages=(UserMessage(content=(TextPart(text="Publish it."),)),),
    step=1,
    usage=Usage(input_tokens=10, output_tokens=5),
    pending_tool_calls=(PUBLISH,),
    tool_results=(),
    approvals=(
        ApprovalRequest(
            request_id=REQUEST_ID, reason="approval_required", call=PUBLISH, effect="write"
        ),
    ),
)
"""A run interrupted for approval on a `publish` tool call."""

BEFORE_MODEL = dataclasses.replace(
    STORED,
    pending_tool_calls=(),
    approvals=(ApprovalRequest(request_id=REQUEST_ID, reason="review the next model call"),),
)
"""A run interrupted by a `before_model` hook: its request is about no tool call."""

APPROVED: Approvals = {REQUEST_ID: Approved()}
DENIED: Approvals = {REQUEST_ID: Denied()}

STARTED = RunStarted(run_id=RUN_ID, agent="assistant")
USAGE = UsageReported(usage=Usage(input_tokens=3, output_tokens=0))


def _refused(code: str) -> RunFailed:
    return RunFailed(error=SerializableError(name="LugosError", message=code, code=code))


def _start(_ctx: AguiStartContext) -> AguiStart:
    return AguiStart(input="unused")


def _resume_body() -> dict[str, JsonValue]:
    """Return the resume body the client posts: one resolved entry for the stored request."""
    entry: JsonValue = {"interruptId": REQUEST_ID, "status": "resolved", "payload": {}}
    return {**run_body("t1", "r2"), "resume": [entry]}


def _durable() -> SavePortDouble:
    return SavePortDouble(name="durable", log=[])


async def _serve(
    agent: YieldingAgent, resumed: AguiResume, release: Callable[[], Awaitable[None]]
) -> tuple[int, str]:
    """Serve one resume of `resumed`, whose run is `agent`, and read the whole response."""

    def resume(_ctx: AguiRequestContext) -> AguiResume:
        return dataclasses.replace(resumed, release=release)

    handler = agui_handler(agent=agent, start=_start, resume=resume)
    response = await handler(run_request(_resume_body()), AbortController().signal)
    return response.status, await read_text(response)


async def _serve_logged(
    events: Sequence[AgentEvent],
    resumed: AguiResume,
    before: Callable[[], None] = lambda: None,
) -> tuple[int, str, list[str]]:
    """Serve a resume whose run yields `events`, with a `release` that logs `released`."""
    log: list[str] = []

    async def release() -> None:
        log.append("released")

    status, text = await _serve(YieldingAgent(events, log, before), resumed, release)
    return status, text, log


def _failing_release(rejected: list[str]) -> Callable[[], Awaitable[None]]:
    """Return a release that logs `release failed` into `rejected`, then raises."""

    async def release() -> None:
        rejected.append("release failed")
        raise RuntimeError("the store is down")

    return release


class ReleaseTest(OfflineAsyncTestCase):
    """FR-FU6: a resume that can have done no work gives its claim back once it ended."""

    async def test_release_after_refusal(self) -> None:
        """FR-FU6: given aguiHandler serving resumes with release whose run emits run.started, then
        only usage events or none, then run.error (codes audit_failed, run_store_failed,
        lease_lost), for a resume whose approvals approve no tool call, durable or not (a
        denial, or an approval of a request about no tool call), when each resume is served,
        then release is called exactly once, after the run emitted its terminal event; the
        client receives RUN_STARTED and RUN_ERROR with the code; and a release that rejects
        leaves the response unchanged
        """
        resumes = [
            AguiResume(resume=STORED, approvals=DENIED, durable=_durable()),
            AguiResume(resume=STORED, approvals=DENIED),
            AguiResume(resume=BEFORE_MODEL, approvals=APPROVED),
        ]
        betweens: list[list[AgentEvent]] = [[], [USAGE], [USAGE, USAGE]]
        for code in ("audit_failed", "run_store_failed", "lease_lost"):
            for between in betweens:
                for resumed in resumes:
                    with self.subTest(code=code, between=len(between), resumed=resumed):
                        events: list[AgentEvent] = [STARTED, *between, _refused(code)]
                        status, text, log = await _serve_logged(events, resumed)

                        self.assertEqual(status, 200)
                        self.assertEqual(log, [*map(event_type, events), "released"])
                        frames = parse_frames(text)
                        # Each usage event is a CUSTOM frame of its own.
                        usage = ["CUSTOM" for _ in between]
                        self.assertEqual(types_of(frames), ["RUN_STARTED", *usage, "RUN_ERROR"])
                        self.assertEqual(frames[-1].get("code"), code)

                        # The same resume with a release that rejects: the response is byte for
                        # byte the same.
                        rejected: list[str] = []
                        failing = await _serve(
                            YieldingAgent(events, []), resumed, _failing_release(rejected)
                        )
                        self.assertEqual(rejected, ["release failed"])
                        self.assertEqual(failing, (status, text))


class KeepClaimTest(OfflineAsyncTestCase):
    """FR-FU7: a resume that may have done work keeps its claim; a raising run gives it back."""

    async def test_claim_kept(self) -> None:
        """FR-FU7: given resumes served with release: a resume that approved a tool call, durable
        or not, refused by an audit sink before its first pull; the same resume whose approved
        tool ran and whose afterTool decision entry the sink refused; a resume whose run emits
        step.started or tool.result before run.error; one that finishes; one whose agent.run
        throws, when they are served, then release is not called in the first four, and the
        fifth awaits release, then answers 500
        """
        approved_only = AguiResume(resume=STORED, approvals=APPROVED)
        refused = _refused("audit_failed")

        # Refused before its first pull: the handler cannot tell it from the next case. A durable
        # resume is no exception: its approved read tool may have run with nothing saved after
        # the claim, and a release would let a second resume run it again (lugos-1uq; decisions,
        # 8 Dec, "Maintainer: AG-UI release option A").
        before_pull = await _serve_logged([STARTED, refused], approved_only)
        _, before_pull_text, before_pull_log = before_pull
        self.assertEqual(before_pull_log, ["run.started", "run.error"])
        durable_before_pull = await _serve_logged(
            [STARTED, refused], dataclasses.replace(approved_only, durable=_durable())
        )
        self.assertEqual(durable_before_pull[2], ["run.started", "run.error"])
        self.assertEqual(types_of(parse_frames(before_pull_text)), ["RUN_STARTED", "RUN_ERROR"])

        # The approved tool ran, then the sink refused its `afterTool` decision entry, so the
        # client sees the same two events; releasing would let a second resume run the tool again.
        executed: list[str] = []
        _, tool_ran_text, tool_ran_log = await _serve_logged(
            [STARTED, refused], approved_only, lambda: executed.append("publish")
        )
        self.assertEqual(executed, ["publish"])
        self.assertEqual(tool_ran_log, ["run.started", "run.error"])
        self.assertEqual(tool_ran_text, before_pull_text)

        # Runs that made progress before their error, durable or approving no tool call.
        progress: list[AgentEvent] = [
            StepStarted(step=1),
            ToolResultReported(
                result=ToolResult(
                    call_id="call-publish", name="publish", kind="denied", output="denied"
                )
            ),
        ]
        for resumed in (
            AguiResume(resume=STORED, approvals=APPROVED, durable=_durable()),
            AguiResume(resume=STORED, approvals=DENIED),
        ):
            for event in progress:
                made = await _serve_logged([STARTED, USAGE, event, refused], resumed)
                self.assertEqual(made[2], ["run.started", "usage", event_type(event), "run.error"])
            finished = await _serve_logged([STARTED, RunFinished(stop_reason="denied")], resumed)
            self.assertEqual(finished[2], ["run.started", "run.finished"])

        # agent.run raises: release is awaited, then 500, as before.
        log: list[str] = []

        async def release() -> None:
            await asyncio.sleep(0)
            log.append("released")

        throwing = YieldingAgent([], [], raises=True)
        status, _ = await _serve(throwing, AguiResume(resume=STORED, approvals=DENIED), release)
        log.append(f"answered {status}")
        self.assertEqual(log, ["released", "answered 500"])

# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/elysia/test/usage/list-the-approval-queue.test.ts
"""Task: show a reviewer the approval requests waiting for them, with `GET {prefix}/approvals`.

The router built by `agui_router` with `approvals` answers it with the actor's pending requests
as JSON. The README describes the routes:
https://github.com/belenos-org/lugos/tree/main/python/ag-ui/README.md
This file shows how `assign` routes requests to reviewers with a time to live, what the queue
keeps out (other reviewers' requests, expired ones), its order, and its refusals.
"""

import json
from collections.abc import AsyncIterator, Sequence
from typing import Never

from lugos.ag_ui import AguiApprovals, AguiAssignContext, AguiStart, AguiStartContext, agui_router
from lugos.core import (
    AbortController,
    ApprovalAnswer,
    ApprovalRecord,
    Budget,
    FinishPart,
    FinishReason,
    HttpRequest,
    HttpResponse,
    Interrupted,
    JsonValue,
    Tool,
    ToolCall,
    ToolContext,
    define_agent,
)
from lugos.hitl import RecordOptions, create_approvals, memory_approval_store
from lugos.testing import OfflineAsyncTestCase, fake_model

DAY = 86_400_000
START = 7_258_118_400_000  # 2200-01-01T00:00:00Z


class Clock:
    """The server's clock, which the test moves."""

    def __init__(self, now: int) -> None:
        """Start at `now`."""
        self.time = now

    def now(self) -> int:
        """Return the time the test set."""
        return self.time


def approved(name: str) -> Tool[Never]:
    """Return a `write` tool that a human approves before it runs."""

    def execute(_input: JsonValue, _ctx: ToolContext) -> JsonValue:
        return f"{name} done"

    tool: Tool[JsonValue] = Tool(
        name=name,
        description=f"Runs {name}.",
        input_schema={"type": "object"},
        effect="write",
        needs_approval=True,
        execute=execute,
    )
    return tool


# Who reviews each tool, and for how long the request stays open: the application's policy.
EDITOR = RecordOptions(assignees=["editor"], ttl_ms=DAY)
ROUTING = {
    "publish": EDITOR,
    "archive": RecordOptions(assignees=["archivist"], ttl_ms=DAY),
    "breaking": RecordOptions(
        assignees=["editor"], ttl_ms=10
    ),  # breaking news: decide now or never
}


async def nothing() -> AsyncIterator[bytes]:
    """Stream an empty body."""
    for chunk in ():
        yield chunk


def actor_of(request: HttpRequest) -> str | HttpResponse:
    """Return the caller named by the `x-user` header (your session lookup), else 401."""
    user = request.headers.get("x-user")
    return HttpResponse(status=401, headers={}, body=nothing()) if user is None else user


def editors_only(actor: str, _record: ApprovalRecord, _answer: ApprovalAnswer) -> object:
    """Let the editor answer."""
    return actor == "editor"


def nothing_to_start(_ctx: AguiStartContext) -> AguiStart:
    """Start nothing: these routers serve no agent."""
    return AguiStart()


def get(url: str, user: str | None = None) -> HttpRequest:
    """Return a GET of `url`, as `user` when given."""
    return HttpRequest(url=url, headers={} if user is None else {"x-user": user})


async def read_text(response: HttpResponse) -> str:
    """Read the whole body as text."""
    return b"".join([chunk async for chunk in response.body]).decode()


def shaped(actual: JsonValue, like: JsonValue) -> JsonValue:
    """Return `actual` cut to the keys of `like`, so that equality reads as `objectContaining`."""
    if isinstance(actual, dict) and isinstance(like, dict):
        return {key: shaped(actual[key], like[key]) for key in like if key in actual}
    if isinstance(actual, list) and isinstance(like, list) and len(actual) == len(like):
        return [shaped(value, pattern) for value, pattern in zip(actual, like, strict=True)]
    return actual


class ListTheApprovalQueueTest(OfflineAsyncTestCase):
    """Listing the approval queue."""

    async def test_queue(self) -> None:
        """FR-EL6: given two pending requests assigned to editor created at different times, one
        assigned to other and one expired, when GET /approvals is sent as editor, then with an
        actor hook returning 401, then editor gets the two pending requests by creation time
        without the expired one and other’s, and the second request gets 401
        """  # noqa: RUF002 (the reference title's apostrophes, verbatim)
        clock = Clock(START)
        # Four runs in turn: each model call asks for one tool call, which interrupts the run.
        tool_calls = ["publish", "archive", "breaking", "publish"]
        writer = define_agent(
            name="writer",
            model=fake_model(
                [
                    [
                        ToolCall(call_id=f"call-{index}", name=name, input="{}"),
                        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                    ]
                    for index, name in enumerate(tool_calls)
                ]
            ),
            tools=[approved(name) for name in ("publish", "archive", "breaking")],
            budget=Budget(max_steps=2),
        )

        def start(_ctx: AguiStartContext) -> AguiStart:
            return AguiStart(input="Handle the next article.")

        # Every interrupt of a run gets the routing of its tool.
        def assign(interrupts: Sequence[Interrupted], _ctx: AguiAssignContext) -> RecordOptions:
            call = interrupts[0].request.call if interrupts else None
            return ROUTING.get("" if call is None else call.name, EDITOR)

        serve = agui_router(
            agents={"writer": writer},
            start=start,
            approvals=AguiApprovals(
                desk=create_approvals(store=memory_approval_store(), clock=clock),
                actor=actor_of,
                can_answer=editors_only,
                assign=assign,
            ),
            # Both routes live under the prefix: the runs and the queue.
            prefix="/ai",
        )
        for index in range(len(tool_calls)):
            clock.time = START + index * 1000
            body: JsonValue = {
                "threadId": "t",
                "runId": f"r{index}",
                "messages": [],
                "tools": [],
                "context": [],
            }
            request = HttpRequest(
                url="http://localhost/ai/agents/writer/runs",
                method="POST",
                headers={"content-type": "application/json", "x-user": "alice"},
                body=json.dumps(body).encode(),
            )
            await read_text(await serve(request, AbortController().signal))
        clock.time = START + 5000

        response = await serve(
            get("http://localhost/ai/approvals", "editor"), AbortController().signal
        )

        self.assertEqual(response.status, 200)
        queue: JsonValue = json.loads(await read_text(response))
        expected: JsonValue = [
            {
                "toolName": "publish",
                "callId": "call-0",
                "input": {},
                "effect": "write",
                "requestReason": "publish needs approval",
                "assignees": ["editor"],
                "createdAt": START,
                "expiresAt": START + DAY,
                "status": "pending",
            },
            {"toolName": "publish", "createdAt": START + 3000, "status": "pending"},
        ]
        self.assertEqual(shaped(queue, expected), expected)
        anonymous = await serve(get("http://localhost/ai/approvals"), AbortController().signal)
        self.assertEqual(anonymous.status, 401)

    async def test_failures_stay_private(self) -> None:
        """given an actor hook or an approval store that throws, when GET /approvals is sent, then
        500 with a generic body that never shows the error
        """
        secret = "db password is hunter2"

        def fail(_request: HttpRequest) -> str:
            raise RuntimeError(secret)

        async def failing_queue(assignee: str) -> tuple[ApprovalRecord, ...]:
            raise RuntimeError(f"{secret} ({assignee})")

        def assign(_interrupts: Sequence[Interrupted], _ctx: AguiAssignContext) -> RecordOptions:
            return RecordOptions(assignees=["editor"], ttl_ms=DAY)

        def everyone(_actor: str, _record: ApprovalRecord, _answer: ApprovalAnswer) -> object:
            return True

        def editor(_request: HttpRequest) -> str:
            return "editor"

        desk = create_approvals(store=memory_approval_store(), clock=Clock(START))
        # The reference spreads the desk into a new object with another `queue`; here a second
        # desk gets its `queue` replaced.
        broken_desk = create_approvals(store=memory_approval_store(), clock=Clock(START))
        broken_desk.queue = failing_queue
        broken = [
            AguiApprovals(desk=desk, actor=fail, can_answer=everyone, assign=assign),
            AguiApprovals(desk=broken_desk, actor=editor, can_answer=everyone, assign=assign),
        ]
        for approvals in broken:
            serve = agui_router(agents={}, start=nothing_to_start, approvals=approvals)

            response = await serve(get("http://localhost/approvals"), AbortController().signal)

            self.assertEqual(response.status, 500)
            self.assertNotIn(secret, await read_text(response))

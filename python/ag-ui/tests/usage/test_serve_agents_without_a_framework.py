# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/elysia/test/usage/serve-agents-without-elysia.test.ts
"""Task: serve agents, their approvals and the queue from a server of your choice.

`agui_router` needs no web framework: it returns `async (HttpRequest, AbortSignal) ->
HttpResponse`, which your server calls or `asgi_app` wraps. The reference's equivalent is
`aguiRouter`, its routes without Elysia. The README describes it:
https://github.com/belenos-org/lugos/tree/main/python/ag-ui/README.md
"""

import json
import time
from collections.abc import AsyncIterator, Sequence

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
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    define_agent,
)
from lugos.hitl import RecordOptions, create_approvals, memory_approval_store
from lugos.testing import OfflineAsyncTestCase, fake_model


class WallClock:
    """The server's clock, in milliseconds."""

    def now(self) -> int:
        """Return the current time."""
        return time.time_ns() // 1_000_000


async def nothing() -> AsyncIterator[bytes]:
    """Stream an empty body."""
    for chunk in ():
        yield chunk


async def text_of(response: HttpResponse) -> str:
    """Read a response's body to its end."""
    return b"".join([chunk async for chunk in response.body]).decode()


class ServeAgentsWithoutAFrameworkTest(OfflineAsyncTestCase):
    """The router alone, called as a server calls it."""

    async def test_serve(self) -> None:
        """given an agent whose tool needs approval behind aguiRouter, when a user starts a run,
        an editor reads the queue and approves, then the tool runs once, and a run not posted as
        JSON gets 415 and an unknown path 404
        """
        published: list[JsonValue] = []

        def execute(value: JsonValue, _ctx: ToolContext) -> JsonValue:
            published.append(value)
            return "published"

        publish: Tool[JsonValue] = Tool(
            name="publish",
            description="Publishes an article.",
            input_schema={"type": "object"},
            effect="write",
            needs_approval=True,
            execute=execute,
        )
        writer = define_agent(
            name="writer",
            model=fake_model(
                [
                    [
                        ToolCall(call_id="call-1", name="publish", input='{"id":7}'),
                        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                    ],
                    [
                        TextDeltaPart(delta="Article 7 is online."),
                        FinishPart(finish_reason=FinishReason(unified="stop")),
                    ],
                ]
            ),
            tools=[publish],
            budget=Budget(max_steps=4),
        )

        def start(_ctx: AguiStartContext) -> AguiStart:
            return AguiStart(input="Publish article 7.")

        def actor(request: HttpRequest) -> str | HttpResponse:
            # Your session, read from the request; here a header stands for it.
            user = request.headers.get("x-user")
            return user or HttpResponse(status=401, headers={}, body=nothing())

        def can_answer(actor: str, _record: ApprovalRecord, _answer: ApprovalAnswer) -> bool:
            return actor == "editor"

        def assign(_events: Sequence[Interrupted], _ctx: AguiAssignContext) -> RecordOptions:
            return RecordOptions(assignees=("editor",), ttl_ms=86_400_000)

        serve = agui_router(
            agents={"writer": writer},
            start=start,
            approvals=AguiApprovals(
                desk=create_approvals(store=memory_approval_store(), clock=WallClock()),
                actor=actor,
                can_answer=can_answer,
                assign=assign,
            ),
            prefix="/ai",
        )

        async def get(path: str) -> HttpResponse:
            url = f"http://localhost{path}"
            request = HttpRequest(url=url, method="GET", headers={"x-user": "editor"}, body=b"")
            return await serve(request, AbortController().signal)

        async def post(
            user: str, body: dict[str, JsonValue], kind: str = "application/json"
        ) -> HttpResponse:
            payload: dict[str, JsonValue] = {"threadId": "thread-1", "messages": [], **body}
            request = HttpRequest(
                url="http://localhost/ai/agents/writer/runs",
                method="POST",
                headers={"content-type": kind, "x-user": user},
                body=json.dumps(payload).encode(),
            )
            return await serve(request, AbortController().signal)

        await text_of(await post("alice", {"runId": "run-1"}))
        self.assertEqual(published, [])

        [pending] = json.loads(await text_of(await get("/ai/approvals")))
        self.assertEqual(
            (pending["toolName"], pending["input"], pending["status"]),
            ("publish", {"id": 7}, "pending"),
        )

        resume: list[JsonValue] = [
            {
                "interruptId": pending["requestId"],
                "status": "resolved",
                "payload": {"answer": "approved"},
            }
        ]
        refused = await post("alice", {"runId": "run-2", "resume": resume})
        self.assertEqual(refused.status, 403)
        approved = await post("editor", {"runId": "run-2", "resume": resume})
        self.assertIn("Article 7 is online.", await text_of(approved))
        self.assertEqual(published, [{"id": 7}])

        # A page on another site can post text/plain without a CORS preflight: it is refused.
        self.assertEqual((await post("alice", {"runId": "run-3"}, "text/plain")).status, 415)
        self.assertEqual((await get("/elsewhere")).status, 404)

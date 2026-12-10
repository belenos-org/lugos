# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Task: serve the router through any ASGI server, and audit the resumes it refuses.

`asgi_app(serve)` turns the router (or a handler) into an ASGI 3 application, written with the
standard library only: give it to uvicorn, hypercorn or granian, or mount it in a FastAPI or
Starlette app with `app.mount("/lugos", asgi_app(router))`. Here a few lines play the server: they
hand the application its scope and the request body, and collect what it sends. `on_refusal`
sees each resume the router refuses before the approval desk, so that an application can audit
it. The README shows the FastAPI mount:
https://github.com/belenos-org/lugos/tree/main/python/ag-ui/README.md
"""

import asyncio
import json
from collections.abc import Mapping, MutableMapping, Sequence

from lugos.ag_ui import (
    AguiApprovals,
    AguiAssignContext,
    AguiRefusal,
    AguiStart,
    AguiStartContext,
    AsgiApp,
    agui_router,
    asgi_app,
)
from lugos.core import (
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
    define_agent,
)
from lugos.hitl import RecordOptions, create_approvals, memory_approval_store
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock

DAY = 86_400_000


async def post(
    app: AsgiApp, path: str, body: JsonValue, actor: str
) -> tuple[int, list[dict[str, JsonValue]] | str]:
    """Play an ASGI server for one POST mounted under /lugos: the status, and the frames or text."""
    data = json.dumps(body).encode()
    # The body arrives in two messages, as a server may deliver it.
    incoming: list[Mapping[str, object]] = [
        {"type": "http.request", "body": data[:10], "more_body": True},
        {"type": "http.request", "body": data[10:], "more_body": False},
    ]
    sent: list[MutableMapping[str, object]] = []

    async def receive() -> Mapping[str, object]:
        if incoming:
            return incoming.pop(0)
        await asyncio.Event().wait()  # the client stays until the answer ends
        return {"type": "http.disconnect"}

    async def send(message: MutableMapping[str, object]) -> None:
        sent.append(message)

    scope = {
        "type": "http",
        "method": "POST",
        "scheme": "http",
        "path": f"/lugos{path}",
        "root_path": "/lugos",
        "query_string": b"",
        "headers": [(b"content-type", b"application/json"), (b"x-actor", actor.encode())],
    }
    await asyncio.wait_for(app(scope, receive, send), 5)
    status = sent[0]["status"]
    text = b"".join(
        chunk for message in sent[1:] if isinstance(chunk := message["body"], bytes)
    ).decode()
    assert isinstance(status, int)
    if not text.startswith("data: "):
        return status, text
    return status, [json.loads(frame[len("data: ") :]) for frame in text.split("\n\n") if frame]


def publish() -> Tool[JsonValue]:
    """Return a `write` tool that needs approval."""
    return Tool(
        name="publish",
        description="Publishes the draft.",
        input_schema={"type": "object"},
        effect="write",
        needs_approval=True,
        execute=lambda _input, _ctx: "published",
    )


class ServeTheRouterThroughAsgiTest(OfflineAsyncTestCase):
    """The router behind an ASGI server, with refusals reported to the application."""

    async def test_serve(self) -> None:
        """given the router with approvals and an on_refusal hook served by asgi_app under
        /lugos, when an author starts a run that asks to publish and then tries to approve it
        himself, then the run interrupts, the resume gets 403, and on_refusal saw the actor and
        the request
        """
        stop = FinishReason(unified="stop")
        calls = FinishReason(unified="tool-calls")
        model = fake_model(
            [
                [
                    ToolCall(call_id="c1", name="publish", input="{}"),
                    FinishPart(finish_reason=calls),
                ],
                [TextDeltaPart(delta="Done."), FinishPart(finish_reason=stop)],
            ]
        )
        writer = define_agent(
            name="writer",
            model=model,
            tools=[publish()],
            budget=Budget(max_steps=4),
            clock=fixed_clock(0),
        )
        refused: list[AguiRefusal] = []

        def actor(request: HttpRequest) -> str | HttpResponse:
            return request.headers.get("x-actor", "anonymous")

        def can_answer(actor: str, _record: ApprovalRecord, _answer: ApprovalAnswer) -> bool:
            # Only editors may approve: the policy is the application's.
            return actor == "editor"

        def assign(_events: Sequence[Interrupted], context: AguiAssignContext) -> RecordOptions:
            # Route by who asked: an author's requests go to the editors, for a day.
            return RecordOptions(assignees=["editor"], ttl_ms=DAY)

        def start(_ctx: AguiStartContext) -> AguiStart:
            return AguiStart(input="Publish the summary.")

        router = agui_router(
            agents={"writer": writer},
            start=start,
            approvals=AguiApprovals(
                desk=create_approvals(store=memory_approval_store(), clock=fixed_clock(0)),
                actor=actor,
                can_answer=can_answer,
                assign=assign,
                on_refusal=refused.append,
            ),
        )
        app: AsgiApp = asgi_app(router)
        new_run: JsonValue = {"threadId": "t1", "runId": "r1", "messages": []}

        status, frames = await post(app, "/agents/writer/runs", new_run, "author")
        assert isinstance(frames, list)
        outcome = frames[-1]["outcome"]
        assert isinstance(outcome, dict) and isinstance(outcome["interrupts"], list)
        [interrupt] = outcome["interrupts"]
        assert isinstance(interrupt, dict)
        self.assertEqual((status, outcome["type"]), (200, "interrupt"))

        entry: JsonValue = {
            "interruptId": interrupt["id"],
            "status": "resolved",
            "payload": {"answer": "approved"},
        }
        resume: JsonValue = {"threadId": "t1", "runId": "r2", "messages": [], "resume": [entry]}
        answer = await post(app, "/agents/writer/runs", resume, "author")
        self.assertEqual(answer, (403, "The actor may not answer these requests."))
        self.assertEqual(
            [(each.status, each.actor, each.request_ids) for each in refused],
            [(403, "author", (interrupt["id"],))],
        )

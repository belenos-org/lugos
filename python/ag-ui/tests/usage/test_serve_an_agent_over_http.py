# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/elysia/test/usage/serve-an-agent-over-http.test.ts
"""Task: serve agents over HTTP with `agui_router`, so that a browser runs them over AG-UI.

The router answers `POST {prefix}/agents/{name}/runs` (`/agents/{name}/runs` without a prefix)
and, with approvals, `GET {prefix}/approvals`. It is a `Serve`, `async (HttpRequest, AbortSignal)
-> HttpResponse`, which a web server of your choice calls (or `asgi_app` wraps). The README
describes it: https://github.com/belenos-org/lugos/tree/main/python/ag-ui/README.md
This file shows the options without approvals, `activities` for custom frames, the refusals
before a run starts, the configuration errors the router raises when it is built, and several
agents in one router, each resumed only on its own route.
"""

import dataclasses
import json
from collections.abc import AsyncIterator

from lugos.ag_ui import (
    ActivitySnapshotEvent,
    AguiActivity,
    AguiApprovals,
    AguiAssignContext,
    AguiStart,
    AguiStartContext,
    agui_router,
)
from lugos.core import (
    AbortController,
    Agent,
    AgentEvent,
    ApprovalAnswer,
    ApprovalRecord,
    Budget,
    FinishPart,
    FinishReason,
    HttpRequest,
    HttpResponse,
    JsonValue,
    LugosConfigError,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolResultReported,
    define_agent,
)
from lugos.hitl import RecordOptions, create_approvals, memory_approval_store
from lugos.testing import OfflineAsyncTestCase, Turn, fake_model, fixed_clock

Frame = dict[str, JsonValue]
DAY = 86_400_000


async def nothing() -> AsyncIterator[bytes]:
    """Stream an empty body."""
    for chunk in ():
        yield chunk


def status_only(status: int) -> HttpResponse:
    """Return a response with `status` and no body."""
    return HttpResponse(status=status, headers={}, body=nothing())


def posted(path: str, body: JsonValue, user: str | None = None) -> HttpRequest:
    """Return the JSON POST a browser sends to `path`, as `user` (the `x-user` header) if any."""
    headers = {"content-type": "application/json", "accept": "text/event-stream"}
    if user is not None:
        headers["x-user"] = user
    return HttpRequest(
        url=f"http://localhost{path}",
        method="POST",
        headers=headers,
        body=json.dumps(body).encode(),
    )


def run_body(**fields: JsonValue) -> dict[str, JsonValue]:
    """Return a run body as an AG-UI client sends it, with `fields` added."""
    body: dict[str, JsonValue] = {
        "threadId": "t",
        "runId": "r",
        "messages": [],
        "tools": [],
        "context": [],
    }
    return {**body, **fields}


async def read_text(response: HttpResponse) -> str:
    """Read the whole body as text."""
    return b"".join([chunk async for chunk in response.body]).decode()


async def frames_of(response: HttpResponse) -> list[Frame]:
    """Return the JSON events of an AG-UI stream: one `data: <json>` frame per event."""
    frames: list[Frame] = []
    for frame in (await read_text(response)).split("\n\n"):
        if frame != "":
            value: JsonValue = json.loads(frame[len("data: ") :])
            assert isinstance(value, dict)
            frames.append(value)
    return frames


def shaped(actual: JsonValue, like: JsonValue) -> JsonValue:
    """Return `actual` cut to the keys of `like`, so that equality reads as `toMatchObject`."""
    if isinstance(actual, dict) and isinstance(like, dict):
        return {key: shaped(actual[key], like[key]) for key in like if key in actual}
    if isinstance(actual, list) and isinstance(like, list) and len(actual) == len(like):
        return [shaped(value, pattern) for value, pattern in zip(actual, like, strict=True)]
    return actual


def tool_calls(name: str) -> list[Turn]:
    """Return the script of a model that calls `name` once, then says `Done.`."""
    return [
        [
            ToolCall(call_id="call-1", name=name, input="{}"),
            FinishPart(finish_reason=FinishReason(unified="tool-calls")),
        ],
        [TextDeltaPart(delta="Done."), FinishPart(finish_reason=FinishReason(unified="stop"))],
    ]


class ServeAnAgentOverHttpTest(OfflineAsyncTestCase):
    """Serving agents over HTTP."""

    async def test_mounted_under_ai(self) -> None:
        """given an agent with a lookup tool mounted under /ai with an activities function, when
        a browser posts a question, then the stream runs from RUN_STARTED to RUN_FINISHED with
        success, carries the answer and an ACTIVITY_SNAPSHOT for the tool result, and an unknown
        agent gets 404 with no stream
        """

        def find(_input: JsonValue, _ctx: ToolContext) -> JsonValue:
            return {"title": "Harbour festival", "words": 812}

        lookup: Tool[JsonValue] = Tool(
            name="lookup",
            description="Finds an article by its slug.",
            input_schema={"type": "object", "properties": {"slug": {"type": "string"}}},
            effect="read",  # a read tool runs without approval
            execute=find,
        )
        reader = define_agent(
            name="reader",
            model=fake_model(
                [
                    [
                        ToolCall(call_id="call-1", name="lookup", input='{"slug":"harbour"}'),
                        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                    ],
                    [
                        TextDeltaPart(delta="It has 812 words."),
                        FinishPart(finish_reason=FinishReason(unified="stop")),
                    ],
                ]
            ),
            tools=[lookup],
            budget=Budget(max_steps=4),
        )

        # The run's input is the last user message: user content, never instructions.
        def start(ctx: AguiStartContext) -> AguiStart | HttpResponse:
            users = [message for message in ctx.body.messages if message.role == "user"]
            content = users[-1].fields.get("content") if users else None
            if isinstance(content, str):
                return AguiStart(input=content)
            return HttpResponse(status=400, headers={}, body=nothing())

        # Custom frames for your front end, here a card for each tool result.
        def activities(event: AgentEvent) -> AguiActivity | None:
            if isinstance(event, ToolResultReported):
                return ActivitySnapshotEvent(
                    message_id=f"card-{event.result.call_id}",
                    activity_type="tool-card",
                    content={"tool": event.result.name},
                )
            return None

        # Elysia mounted the plugin under its `prefix`; the router takes the same `prefix`.
        serve = agui_router(
            agents={"reader": reader}, start=start, activities=activities, prefix="/ai"
        )

        async def post(agent: str, body: JsonValue) -> HttpResponse:
            return await serve(posted(f"/ai/agents/{agent}/runs", body), AbortController().signal)

        def question(text: str) -> dict[str, JsonValue]:
            return {
                "threadId": "thread-1",
                "runId": "browser-run-1",
                "messages": [{"id": "m1", "role": "user", "content": text}],
                "tools": [],
                "context": [],
            }

        response = await post("reader", question("How long is the harbour article?"))

        self.assertEqual(response.headers.get("content-type"), "text/event-stream")
        frames = await frames_of(response)
        started: Frame = {"type": "RUN_STARTED", "threadId": "thread-1", "runId": "browser-run-1"}
        self.assertEqual(shaped(frames[0], started), started)
        card: Frame = {
            "type": "ACTIVITY_SNAPSHOT",
            "messageId": "card-call-1",
            "activityType": "tool-card",
            "content": {"tool": "lookup"},
        }
        self.assertIn(card, [shaped(frame, card) for frame in frames])
        delta: Frame = {"type": "TEXT_MESSAGE_CONTENT", "delta": "It has 812 words."}
        self.assertIn(delta, [shaped(frame, delta) for frame in frames])
        finished: Frame = {"type": "RUN_FINISHED", "outcome": {"type": "success"}}
        self.assertEqual(shaped(frames[-1], finished), finished)

        # Before a run starts, a refusal is an HTTP status with no event stream.
        unknown = await post("ghost", question("Hello?"))
        self.assertEqual(unknown.status, 404)
        self.assertNotEqual(unknown.headers.get("content-type"), "text/event-stream")
        self.assertEqual((await post("reader", {"messages": "not AG-UI"})).status, 400)

    async def test_configuration_and_no_approvals(self) -> None:
        """FR-EL7: given approvals missing a hook, two agents with one name, and a plugin without
        approvals, when it is built and used, then the missing hooks and the shared name throw
        LugosConfigError, an unknown agent gets 404, and without approvals the queue is 404, a
        resume 400 and an interrupt a RUN_ERROR
        """
        desk = create_approvals(store=memory_approval_store(), clock=fixed_clock(0))

        def can_answer(_actor: str, _record: ApprovalRecord, _answer: ApprovalAnswer) -> object:
            return True

        def assign(_events: object, _ctx: AguiAssignContext) -> RecordOptions:
            return RecordOptions(assignees=["editor"], ttl_ms=DAY)

        def actor(_request: HttpRequest) -> str:
            return "editor"

        def nothing_to_start(_ctx: AguiStartContext) -> AguiStart:
            return AguiStart()

        hooks = AguiApprovals(desk=desk, actor=actor, can_answer=can_answer, assign=assign)
        # Approvals fail closed: each hook is required. The reference removes a hook from the
        # object, which its type refuses too; here the field is set to None, which pyright would
        # refuse in a constructor call.
        for missing, name in (
            ("actor", "actor"),
            ("can_answer", "canAnswer"),
            ("assign", "assign"),
        ):
            without = dataclasses.replace(hooks, **{missing: None})
            with self.assertRaises(LugosConfigError) as raised:
                agui_router(agents={}, start=nothing_to_start, approvals=without)
            self.assertIn(f"approvals.{name}", str(raised.exception))

        # A stored run records its agent's name, so two agents sharing one would accept each
        # other's resumes.
        def twin() -> Agent:
            return define_agent(name="twin", model=fake_model([]), budget=Budget(max_steps=2))

        with self.assertRaises(LugosConfigError) as shared:
            agui_router(agents={"first": twin(), "second": twin()}, start=nothing_to_start)
        self.assertIn("'twin'", str(shared.exception))

        # A router without approvals.
        def published(_input: JsonValue, _ctx: ToolContext) -> JsonValue:
            return "published"

        publish: Tool[JsonValue] = Tool(
            name="publish",
            description="Publish an article.",
            input_schema={"type": "object"},
            effect="write",
            needs_approval=True,
            execute=published,
        )
        writer = define_agent(
            name="writer",
            model=fake_model(
                [
                    [
                        ToolCall(call_id="call-1", name="publish", input="{}"),
                        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                    ]
                ]
            ),
            tools=[publish],
            budget=Budget(max_steps=4),
        )

        def start(_ctx: AguiStartContext) -> AguiStart:
            return AguiStart(input="Publish.")

        # Without prefix, the routes sit at the root: POST /agents/<name>/runs, and with approvals
        # GET /approvals.
        serve = agui_router(agents={"writer": writer}, start=start)

        async def post(**fields: JsonValue) -> HttpResponse:
            request = posted("/agents/writer/runs", run_body(**fields))
            return await serve(request, AbortController().signal)

        # Nobody could answer the request, so the run must not look resumable.
        served = await post()
        self.assertEqual(served.status, 200)
        frames = await frames_of(served)
        failed: Frame = {"type": "RUN_ERROR", "code": "interrupt_not_recorded"}
        self.assertEqual(shaped(frames[-1], failed), failed)
        self.assertNotIn("RUN_FINISHED", [frame["type"] for frame in frames])

        resume: JsonValue = [
            {"interruptId": "any", "status": "resolved", "payload": {"answer": "approved"}}
        ]
        self.assertEqual((await post(resume=resume)).status, 400)
        # Elysia answered its own 404 for a route it does not have; the router answers 404
        # `Not found.`.
        queue = await serve(HttpRequest(url="http://localhost/approvals"), AbortController().signal)
        self.assertEqual(queue.status, 404)

        # An agent name the router does not serve: a status, never an event stream.
        unknown = await serve(posted("/agents/ghost/runs", run_body()), AbortController().signal)
        self.assertEqual(unknown.status, 404)
        self.assertNotEqual(unknown.headers.get("content-type"), "text/event-stream")

    async def test_each_agent_on_its_own_route(self) -> None:
        """given two agents with approvals, a writer and a translator, when a resume of the
        writer’s run is posted to the translator’s route, then it gets 404, the request stays
        pending and no tool runs; the same resume on the writer’s route runs the writer’s tool
        """  # noqa: RUF002 (the reference title's apostrophes, verbatim)
        ran: list[str] = []

        def publishing(agent: str) -> Tool[JsonValue]:
            def execute(_input: JsonValue, _ctx: ToolContext) -> JsonValue:
                ran.append(agent)
                return "published"

            return Tool(
                name="publish",
                description="Publish an article.",
                input_schema={"type": "object"},
                effect="write",
                needs_approval=True,
                execute=execute,
            )

        # Both agents have a tool named publish: a run must never resume with the other's tools.
        def agent_of(name: str) -> Agent:
            return define_agent(
                name=name,
                model=fake_model(tool_calls("publish")),
                tools=[publishing(name)],
                budget=Budget(max_steps=4),
            )

        desk = create_approvals(store=memory_approval_store(), clock=fixed_clock(0))

        def start(ctx: AguiStartContext) -> AguiStart:
            return AguiStart() if ctx.resuming else AguiStart(input="Publish the article.")

        def actor(request: HttpRequest) -> str | HttpResponse:
            user = request.headers.get("x-user")
            return status_only(401) if user is None else user

        def can_answer(user: str, _record: ApprovalRecord, _answer: ApprovalAnswer) -> object:
            return user == "editor"

        def assign(_events: object, _ctx: AguiAssignContext) -> RecordOptions:
            return RecordOptions(assignees=["editor"], ttl_ms=DAY)

        serve = agui_router(
            agents={"writer": agent_of("writer"), "translator": agent_of("translator")},
            start=start,
            approvals=AguiApprovals(desk=desk, actor=actor, can_answer=can_answer, assign=assign),
        )

        async def post(agent: str, user: str, **fields: JsonValue) -> HttpResponse:
            request = posted(f"/agents/{agent}/runs", run_body(**fields), user)
            return await serve(request, AbortController().signal)

        await read_text(await post("writer", "alice"))
        [pending] = await desk.queue("editor")
        resume: JsonValue = [
            {
                "interruptId": pending.request_id,
                "status": "resolved",
                "payload": {"answer": "approved"},
            }
        ]

        wrong = await post("translator", "editor", resume=resume)

        self.assertEqual(wrong.status, 404)
        record = await desk.get(pending.request_id)
        self.assertEqual(None if record is None else record.status, "pending")
        self.assertEqual(ran, [])

        right = await post("writer", "editor", resume=resume)

        self.assertIn('"outcome":{"type":"success"}', await read_text(right))
        self.assertEqual(ran, ["writer"])

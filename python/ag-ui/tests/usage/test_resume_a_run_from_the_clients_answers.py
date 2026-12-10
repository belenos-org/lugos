# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/ag-ui/test/usage/resume-a-run-from-the-clients-answers.test.ts
"""Task: resume an interrupted run from the answers a client sends.

The page answers an interrupt with a new AG-UI run whose body holds `resume` entries; the `resume`
hook turns them into the stored run and its approvals, the requests still pending, or an
`HttpResponse`. The guide does it with an approval desk; this file keeps the requests in a `dict`,
so that every step is visible: https://github.com/belenos-org/lugos/tree/main/python/ag-ui/README.md
"""

import asyncio
import json
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from dataclasses import dataclass, field

from lugos.ag_ui import (
    AguiPending,
    AguiPendingRequest,
    AguiRequestContext,
    AguiResume,
    AguiResumeEntry,
    AguiStart,
    AguiStartContext,
    Serve,
    agui_handler,
)
from lugos.core import (
    AbortController,
    Agent,
    ApprovalAnswer,
    Approvals,
    Approved,
    Budget,
    Denied,
    FinishPart,
    FinishReason,
    HttpRequest,
    HttpResponse,
    Interrupted,
    JsonValue,
    ModelPort,
    ModelStreamPart,
    SerializedRunState,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    Usage,
    define_agent,
    message_to_json,
)
from lugos.testing import FakeModel, OfflineAsyncTestCase, fake_model

Frame = dict[str, JsonValue]

STORED = SerializedRunState(
    run_id="run-1",
    agent="editor",
    messages=(),
    step=1,
    usage=Usage(input_tokens=0, output_tokens=0),
    pending_tool_calls=(),
    tool_results=(),
    approvals=(),
)
"""A stored run, for the type demonstration only."""


def posted(body: dict[str, JsonValue]) -> HttpRequest:
    """Return the POST of a `RunAgentInput` with `body`'s keys."""
    whole: dict[str, JsonValue] = {"threadId": "thread-1", "messages": [], **body}
    return HttpRequest(
        url="http://localhost/agents/editor/runs",
        method="POST",
        headers={"content-type": "application/json", "accept": "text/event-stream"},
        body=json.dumps(whole).encode(),
    )


async def send(serve: Serve, request: HttpRequest) -> HttpResponse:
    """Send `request` to `serve`, from a client that stays."""
    return await serve(request, AbortController().signal)


async def read_text(response: HttpResponse) -> str:
    """Read the whole body as text."""
    return b"".join([chunk async for chunk in response.body]).decode()


async def frames_of(response: HttpResponse) -> list[Frame]:
    """Return the events of an SSE body."""
    return [
        json.loads(frame[len("data: ") :])
        for frame in (await read_text(response)).split("\n\n")
        if frame.startswith("data: ")
    ]


def text_response(status: int, text: str) -> HttpResponse:
    """Return a plain-text answer."""

    async def body() -> AsyncIterator[bytes]:
        yield text.encode()

    return HttpResponse(status=status, headers={"content-type": "text/plain"}, body=body())


def call_publish(call_id: str) -> list[ModelStreamPart]:
    """Return a reply that calls `publish`."""
    return [
        ToolCall(call_id=call_id, name="publish", input="{}"),
        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
    ]


def answer(text: str) -> list[ModelStreamPart]:
    """Return a reply that answers `text`."""
    return [TextDeltaPart(delta=text), FinishPart(finish_reason=FinishReason(unified="stop"))]


@dataclass(frozen=True, slots=True, kw_only=True)
class Editor:
    """An editor agent, its model, and the context of each `publish` that ran."""

    agent: Agent
    model: FakeModel
    published: list[object]


def editor(script: Sequence[Sequence[ModelStreamPart]]) -> Editor:
    """Return an editor whose `publish` tool waits for a person."""
    published: list[object] = []

    def run_publish(_input: JsonValue, ctx: ToolContext) -> JsonValue:
        published.append(ctx.context)
        return {"published": True}

    publish: Tool[JsonValue] = Tool(
        name="publish",
        description="Publishes the draft.",
        input_schema={"type": "object"},
        effect="write",
        needs_approval=True,
        execute=run_publish,
    )
    model = fake_model(script)
    agent = define_agent(name="editor", model=model, tools=[publish], budget=Budget(max_steps=4))
    return Editor(agent=agent, model=model, published=published)


@dataclass(kw_only=True)
class ApprovalStore:
    """The application's approval store: each recorded interrupt event, by its request id."""

    requests: dict[str, Interrupted] = field(default_factory=lambda: {})
    contexts: list[AguiRequestContext] = field(default_factory=lambda: [])

    def interrupts(self, events: Sequence[Interrupted], ctx: AguiRequestContext) -> dict[str, str]:
        """Record `events` and give each request its expiry."""
        self.contexts.append(ctx)
        for event in events:
            self.requests[event.request.request_id] = event
        return {event.request.request_id: "2200-01-01T00:00:00.000Z" for event in events}

    def stored(self, ctx: AguiRequestContext) -> tuple[AguiResumeEntry, Interrupted] | None:
        """Return the first resume entry of the body and its stored event, if both exist."""
        entries = ctx.body.resume or ()
        if not entries or entries[0].interrupt_id not in self.requests:
            return None
        return entries[0], self.requests[entries[0].interrupt_id]


def interrupt_ids_of(frame: Frame) -> list[str]:
    """Return the interrupt ids a client reads from RUN_FINISHED's interrupt outcome."""
    outcome = frame.get("outcome")
    interrupts = outcome.get("interrupts") if isinstance(outcome, dict) else None
    if not isinstance(interrupts, list):
        return []
    return [
        item["id"] for item in interrupts if isinstance(item, dict) and isinstance(item["id"], str)
    ]


def approve(ids: Sequence[str], run_id: str) -> dict[str, JsonValue]:
    """Return the body keys of an AG-UI run that approves the interrupts `ids`."""
    resume: list[JsonValue] = [
        {"interruptId": interrupt_id, "status": "resolved", "payload": {"answer": "approved"}}
        for interrupt_id in ids
    ]
    return {"runId": run_id, "resume": resume}


def answer_of(entry: AguiResumeEntry) -> ApprovalAnswer:
    """Return the answer a resume entry carries.

    A cancelled entry is a denial; a resolved one reads the page's payload, and anything but an
    explicit approval is a denial too.
    """
    if entry.status == "cancelled":
        return Denied(reason="cancelled")
    payload = entry.payload
    approved = isinstance(payload, dict) and payload.get("answer") == "approved"
    return Approved() if approved else Denied(reason="declined by the reviewer")


def resume_or_409(
    store: ApprovalStore,
) -> Callable[[AguiRequestContext], AguiResume | HttpResponse]:
    """Return a resume hook that resumes the stored run, or refuses with 409."""

    def resume(ctx: AguiRequestContext) -> AguiResume | HttpResponse:
        found = store.stored(ctx)
        if found is None:
            return text_response(409, "")
        entry, stored = found
        approvals: Approvals = {stored.request.request_id: answer_of(entry)}
        return AguiResume(resume=stored.state, approvals=approvals)

    return resume


def approvals_of(resume: AguiResume) -> Approvals:
    """Return a resume's approvals: core's, by request id, the interruptId the client answers."""
    return resume.approvals


class ResumingARunFromTheAnswersOfAClientTest(OfflineAsyncTestCase):
    """Resume a run from the answers of a client."""

    async def test_approve(self) -> None:
        """given a run that paused on an approval, when the client sends its approval as a new
        AG-UI run, then the resume hook gives the stored run and the approvals, the same lugos run
        goes on with its tool call, and the stream ends with the answer; an unknown interrupt gets
        the hook's own 409 as is
        """
        made = editor([call_publish("call-1"), answer("Published.")])
        store = ApprovalStore()
        unknown = text_response(409, "This request is unknown or already answered.")

        def start(ctx: AguiStartContext) -> AguiStart:
            user = ctx.request.headers.get("x-user", "anonymous")
            return AguiStart(input="Publish my draft.", context={"user": user})

        def resume(ctx: AguiRequestContext) -> AguiResume | HttpResponse:
            found = store.stored(ctx)
            # An HttpResponse the hook returns is sent as is: status, headers and body.
            if found is None:
                return unknown
            entry, stored = found
            # The resumed run never inherits start's context: the hook gives its own.
            return AguiResume(
                resume=stored.state,
                approvals={stored.request.request_id: answer_of(entry)},
                context={"user": "reviewer"},
            )

        serve = agui_handler(
            agent=made.agent, start=start, interrupts=store.interrupts, resume=resume
        )

        first = await frames_of(await send(serve, posted({"runId": "run-1"})))
        ids = interrupt_ids_of(first[-1])
        self.assertEqual(len(ids), 1)
        self.assertEqual(made.published, [])
        stored = next(iter(store.requests.values()))

        second = await frames_of(await send(serve, posted(approve(ids, "run-2"))))

        # A new AG-UI run with the client's run id, over the same lugos run.
        self.assertEqual(
            (second[0]["type"], second[0]["runId"], second[0]["metadata"]),
            ("RUN_STARTED", "run-2", {"lugos": {"runId": stored.state.run_id}}),
        )
        self.assertEqual(
            (second[1]["type"], second[1]["toolCallId"]), ("TOOL_CALL_RESULT", "call-1")
        )
        self.assertEqual(
            (second[-1]["type"], second[-1]["runId"], second[-1]["outcome"], second[-1]["result"]),
            ("RUN_FINISHED", "run-2", {"type": "success"}, "Published."),
        )
        self.assertEqual(made.published, [{"user": "reviewer"}])
        # An unknown interrupt id is the application's to refuse, with its own HttpResponse.
        refused = await send(serve, posted(approve(["request-unknown"], "run-3")))
        self.assertIs(refused, unknown)
        self.assertEqual(await read_text(refused), "This request is unknown or already answered.")

    async def test_cancel(self) -> None:
        """given a run that paused on an approval, when the user cancels it in the page, then the
        tool does not run, the model receives the denial with its reason, and the run ends with
        its answer
        """
        made = editor([call_publish("call-1"), answer("I did not publish it.")])
        store = ApprovalStore()

        def start(_ctx: AguiStartContext) -> AguiStart:
            return AguiStart(input="Publish my draft.")

        serve = agui_handler(
            agent=made.agent,
            start=start,
            interrupts=store.interrupts,
            resume=resume_or_409(store),
        )
        ids = interrupt_ids_of((await frames_of(await send(serve, posted({"runId": "run-1"}))))[-1])

        cancel: list[JsonValue] = [
            {"interruptId": interrupt_id, "status": "cancelled"} for interrupt_id in ids
        ]
        frames = await frames_of(await send(serve, posted({"runId": "run-2", "resume": cancel})))

        self.assertEqual(made.published, [])
        result = next(frame for frame in frames if frame["type"] == "TOOL_CALL_RESULT")
        self.assertEqual(result["toolCallId"], "call-1")
        self.assertIn("cancelled", str(result["content"]))
        sent = [message_to_json(message) for message in made.model.requests[1].messages]
        self.assertIn("cancelled", json.dumps(sent))
        self.assertEqual(
            (frames[-1]["outcome"], frames[-1]["result"]),
            ({"type": "success"}, "I did not publish it."),
        )

    async def test_pause_again(self) -> None:
        """given a resumed run that pauses again, when it is served, then the interrupts hook
        receives the request context of the resume, so the new request is bound to the user who
        answered
        """
        made = editor([call_publish("call-1"), call_publish("call-2")])
        store = ApprovalStore()

        def start(_ctx: AguiStartContext) -> AguiStart:
            return AguiStart(input="Publish twice.")

        serve = agui_handler(
            agent=made.agent,
            start=start,
            interrupts=store.interrupts,
            resume=resume_or_409(store),
        )
        first = posted({"runId": "run-1"})
        ids = interrupt_ids_of((await frames_of(await send(serve, first)))[-1])
        second = posted(approve(ids, "run-2"))

        frames = await frames_of(await send(serve, second))

        outcome = frames[-1]["outcome"]
        assert isinstance(outcome, dict)
        self.assertEqual((frames[-1]["type"], outcome["type"]), ("RUN_FINISHED", "interrupt"))
        self.assertIs(store.contexts[0].request, first)
        self.assertIs(store.contexts[1].request, second)
        self.assertEqual([ctx.body.run_id for ctx in store.contexts], ["run-1", "run-2"])
        resume = approve(ids, "run-2")["resume"]
        assert isinstance(resume, list)
        self.assertEqual(
            [entry.fields for entry in store.contexts[1].body.resume or ()],
            resume,
        )

    async def test_pending(self) -> None:
        """given a resume hook that finds requests still waiting for another answer, when it
        returns them as pending, then the client reads RUN_STARTED and an interrupt outcome
        listing them with their expiry, and no model call is made
        """
        made = editor([call_publish("call-1")])
        store = ApprovalStore()

        def start(_ctx: AguiStartContext) -> AguiStart:
            return AguiStart(input="Publish my draft.")

        # A second reviewer must also approve: the request stays pending.
        def resume(ctx: AguiRequestContext) -> AguiPending:
            entries = ctx.body.resume or ()
            stored = store.requests.get(entries[0].interrupt_id if entries else "")
            pending = (
                [AguiPendingRequest(request=stored.request, expires_at="2200-01-02T00:00:00.000Z")]
                if stored is not None
                else []
            )
            run_id = stored.state.run_id if stored is not None else ""
            return AguiPending(pending=pending, run_id=run_id)

        serve = agui_handler(
            agent=made.agent, start=start, interrupts=store.interrupts, resume=resume
        )
        first = await frames_of(await send(serve, posted({"runId": "run-1"})))
        ids = interrupt_ids_of(first[-1])
        stored = next(iter(store.requests.values()))

        frames = await frames_of(await send(serve, posted(approve(ids, "run-2"))))

        self.assertEqual(
            frames,
            [
                {
                    "type": "RUN_STARTED",
                    "threadId": "thread-1",
                    "runId": "run-2",
                    "protocolVersion": "1.0",
                    "metadata": {"lugos": {"runId": stored.state.run_id}},
                },
                {
                    "type": "RUN_FINISHED",
                    "threadId": "thread-1",
                    "runId": "run-2",
                    "outcome": {
                        "type": "interrupt",
                        "interrupts": [
                            {
                                "id": ids[0],
                                "reason": "tool_approval",
                                "message": stored.request.reason,
                                "toolCallId": "call-1",
                                "expiresAt": "2200-01-02T00:00:00.000Z",
                                "metadata": {"lugos": {"effect": "write"}},
                            }
                        ],
                    },
                    # Nothing ran for this AG-UI run: its usage is zero.
                    "usage": [{"inputTokens": 0, "outputTokens": 0}],
                    "metadata": {"lugos": {"stopReason": "interrupted"}},
                },
            ],
        )
        self.assertEqual(len(made.model.requests), 1)

    async def test_release(self) -> None:
        """given a resume that agent.run refuses, such as a per-run model with another id, when
        it is served, then the handler awaits release before answering 500, still answers 500
        when release fails, and never calls release once the run started
        """
        made = editor([call_publish("call-1")])
        store = ApprovalStore()

        def start(_ctx: AguiStartContext) -> AguiStart:
            return AguiStart(input="Publish.")

        await frames_of(
            await send(
                agui_handler(agent=made.agent, start=start, interrupts=store.interrupts),
                posted({"runId": "run-1"}),
            )
        )
        stored = next(iter(store.requests.values()))
        log: list[str] = []

        def resume_with(model: ModelPort, release: Callable[[], Awaitable[None]]) -> Serve:
            # `release` gives the claim on the stored run back, so the same answers can be resent.
            def resume(_ctx: AguiRequestContext) -> AguiResume:
                return AguiResume(
                    resume=stored.state,
                    approvals={stored.request.request_id: Approved()},
                    model=model,
                    release=release,
                )

            return agui_handler(
                agent=made.agent, start=start, interrupts=store.interrupts, resume=resume
            )

        async def released() -> None:
            await asyncio.sleep(0)
            log.append("released")

        async def release_fails() -> None:
            log.append("release failed")
            raise RuntimeError("the store is down")

        async def answer_with(serve: Serve) -> HttpResponse:
            response = await send(serve, posted(approve([stored.request.request_id], "run-2")))
            log.append(f"answered {response.status}")
            return response

        await answer_with(resume_with(fake_model([], id="other:model"), released))
        await answer_with(resume_with(fake_model([], id="other:model"), release_fails))
        ok = await answer_with(resume_with(fake_model([answer("Published.")]), released))

        self.assertEqual(
            log,
            ["released", "answered 500", "release failed", "answered 500", "answered 200"],
        )
        self.assertEqual((await frames_of(ok))[-1]["outcome"], {"type": "success"})

    async def test_refused_resume(self) -> None:
        """given a handler without a resume hook, or a resume hook that throws, when a body with
        resume entries comes in, then the client gets 400 or a generic 500 and nothing runs
        """
        model = fake_model([])
        agent = define_agent(name="editor", model=model, budget=Budget(max_steps=2))
        starts: list[bool] = []

        def start(ctx: AguiStartContext) -> AguiStart:
            starts.append(ctx.resuming)
            return AguiStart(input="Publish.")

        def throwing(_ctx: AguiRequestContext) -> AguiResume:
            raise RuntimeError("SECRET: the approval store is down")

        body = approve(["request-1"], "run-2")

        no_resume = await send(agui_handler(agent=agent, start=start), posted(body))
        thrown = await send(agui_handler(agent=agent, start=start, resume=throwing), posted(body))

        self.assertEqual(no_resume.status, 400)
        self.assertEqual(thrown.status, 500)
        self.assertNotIn("SECRET", await read_text(thrown))
        self.assertEqual(starts, [])
        self.assertEqual(model.requests, ())
        # The approvals are core's, by request id: the interruptId the client answers with.
        approvals = approvals_of(AguiResume(resume=STORED, approvals={"request-1": Approved()}))
        self.assertEqual(approvals, {"request-1": Approved()})

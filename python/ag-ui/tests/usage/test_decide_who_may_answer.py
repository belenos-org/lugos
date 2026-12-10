# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/elysia/test/usage/decide-who-may-answer.test.ts
"""Task: decide who may answer an approval request, with the hooks of `AguiApprovals`.

`actor` says who calls, `can_answer` whether this actor may give this answer to this request, and
`assign` who is asked, for how long, from the interrupts and an `AguiAssignContext` (the request
that raised them and its actor). Each hook may be synchronous or asynchronous. The README
describes them: https://github.com/belenos-org/lugos/tree/main/python/ag-ui/README.md
This file shows a policy per tool and per answer, `assign` routing by the asking actor, the strict
consent of `can_answer`, the order of the checks, the malformed answers a browser may send, and
that every refusal writes nothing, so the right resume still works afterwards.
"""

import json
from collections.abc import AsyncIterator, Callable, Sequence
from dataclasses import dataclass
from typing import Never

from lugos.ag_ui import AguiApprovals, AguiAssignContext, AguiStart, AguiStartContext, agui_router
from lugos.core import (
    UNSET,
    AbortController,
    ApprovalAnswer,
    ApprovalRecord,
    Approved,
    Budget,
    FinishPart,
    FinishReason,
    HttpRequest,
    HttpResponse,
    Interrupted,
    JsonValue,
    ModelStreamPart,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    define_agent,
)
from lugos.hitl import RecordOptions, create_approvals, memory_approval_store
from lugos.testing import FakeModel, OfflineAsyncTestCase, fake_model, fixed_clock

Frame = dict[str, JsonValue]
CanAnswer = Callable[[str, ApprovalRecord, ApprovalAnswer], object]
Assign = Callable[[Sequence[Interrupted], AguiAssignContext], RecordOptions]


async def nothing() -> AsyncIterator[bytes]:
    """Stream an empty body."""
    for chunk in ():
        yield chunk


def status_only(status: int) -> HttpResponse:
    """Return a response with `status` and no body."""
    return HttpResponse(status=status, headers={}, body=nothing())


def shaped(actual: JsonValue, like: JsonValue) -> JsonValue:
    """Return `actual` cut to the keys of `like`, so that equality reads as `toMatchObject`."""
    if isinstance(actual, dict) and isinstance(like, dict):
        return {key: shaped(actual[key], like[key]) for key in like if key in actual}
    if isinstance(actual, list) and isinstance(like, list) and len(actual) == len(like):
        return [shaped(value, pattern) for value, pattern in zip(actual, like, strict=True)]
    return actual


def to_editor(_events: Sequence[Interrupted], _ctx: AguiAssignContext) -> RecordOptions:
    """Assign every request to `editor` for a day."""
    return RecordOptions(assignees=["editor"], ttl_ms=86_400_000)


@dataclass(frozen=True, slots=True)
class Posted:
    """A response as the browser reads it: its status and its last frame."""

    status: int
    finished: Frame | None


class Newsroom:
    """A newsroom app whose tools (`publish` unless `tools` says otherwise) need approval.

    Its policy is `can_answer` and an optional `assign` (every request to `editor` by default),
    with a `start` that can refuse resumes. Its methods are the app's routes; `ran` holds the input
    of each tool call that ran.
    """

    def __init__(
        self,
        can_answer: CanAnswer,
        *,
        tools: Sequence[str] = ("publish",),
        assign: Assign = to_editor,
    ) -> None:
        """Build the router."""
        self.ran: list[JsonValue] = []
        self.refuse_resume: HttpResponse | None = None

        def approved(name: str) -> Tool[Never]:
            def execute(value: JsonValue, _ctx: ToolContext) -> JsonValue:
                self.ran.append(value)
                return f"{name} done"

            tool: Tool[JsonValue] = Tool(
                name=name,
                description=f"Runs {name} on an article.",
                input_schema={"type": "object", "properties": {"slug": {"type": "string"}}},
                effect="write",
                needs_approval=True,
                execute=execute,
            )
            return tool

        # Scripted models, one per run: a new run asks for one tool call per tool, a resumed one
        # answers.
        def asks() -> FakeModel:
            calls: list[ModelStreamPart] = [
                ToolCall(call_id=f"call-{name}", name=name, input='{"slug":"draft"}')
                for name in tools
            ]
            calls.append(FinishPart(finish_reason=FinishReason(unified="tool-calls")))
            return fake_model([calls])

        def answers() -> FakeModel:
            return fake_model(
                [
                    [
                        TextDeltaPart(delta="Done."),
                        FinishPart(finish_reason=FinishReason(unified="stop")),
                    ]
                ]
            )

        writer = define_agent(
            name="writer",
            model=fake_model([]),
            tools=[approved(name) for name in tools],
            budget=Budget(max_steps=4),
        )

        # Your session lookup; a header stands in for it here.
        def actor(request: HttpRequest) -> str | HttpResponse:
            user = request.headers.get("x-user")
            return status_only(401) if user is None else user

        approvals = AguiApprovals(
            desk=create_approvals(store=memory_approval_store(), clock=fixed_clock(0)),
            actor=actor,
            can_answer=can_answer,
            assign=assign,
        )

        def start(ctx: AguiStartContext) -> AguiStart | HttpResponse:
            if ctx.resuming and self.refuse_resume is not None:
                return self.refuse_resume  # for example a rate limit
            # A resumed run inherits no model: `start` gives it again.
            if ctx.resuming:
                return AguiStart(model=answers())
            return AguiStart(input="Publish the summary.", model=asks())

        self.serve = agui_router(agents={"writer": writer}, start=start, approvals=approvals)

    async def post(self, user: str | None = None, **fields: JsonValue) -> Posted:
        """Post a run body with `fields`, as `user` when given; read its last frame if it ran."""
        headers = {"content-type": "application/json"}
        if user is not None:
            headers["x-user"] = user
        body: dict[str, JsonValue] = {
            "threadId": "t",
            "runId": "r",
            "messages": [],
            "tools": [],
            "context": [],
        }
        request = HttpRequest(
            url="http://localhost/agents/writer/runs",
            method="POST",
            headers=headers,
            body=json.dumps({**body, **fields}).encode(),
        )
        response = await self.serve(request, AbortController().signal)
        ok = 200 <= response.status < 300
        text = b"".join([chunk async for chunk in response.body]).decode() if ok else ""
        frames = [frame for frame in text.split("\n\n") if frame != ""]
        finished: JsonValue = json.loads(frames[-1][len("data: ") :]) if frames else None
        return Posted(response.status, finished if isinstance(finished, dict) else None)

    async def queue(self, user: str) -> list[JsonValue]:
        """Return the statuses of the requests in `user`'s queue."""
        request = HttpRequest(url="http://localhost/approvals", headers={"x-user": user})
        response = await self.serve(request, AbortController().signal)
        body: JsonValue = json.loads(b"".join([chunk async for chunk in response.body]))
        if not isinstance(body, list):
            return []
        return [record["status"] for record in body if isinstance(record, dict)]

    async def requests(self, user: str = "alice") -> list[str]:
        """`user` starts a run, which waits for approval; return the request ids of its
        interrupt.
        """
        finished = (await self.post(user)).finished
        outcome = None if finished is None else finished.get("outcome")
        interrupts = outcome.get("interrupts") if isinstance(outcome, dict) else None
        if not isinstance(interrupts, list):
            return []
        return [str(each["id"]) for each in interrupts if isinstance(each, dict)]

    async def interrupted(self) -> str:
        """Alice starts a run, which waits for approval; return the request id of its interrupt."""
        ids = await self.requests()
        return ids[0] if ids else ""

    async def resume(self, entries: Sequence[JsonValue], user: str | None = None) -> Posted:
        """Resume with `entries`, as `user` when given."""
        return await self.post(user, resume=list(entries))


def approve(interrupt_id: str, value: JsonValue | None = None) -> JsonValue:
    """Return an entry approving `interrupt_id`, with an edited input when `value` is given."""
    payload: dict[str, JsonValue] = {"answer": "approved"}
    if value is not None:
        payload["input"] = value
    return {"interruptId": interrupt_id, "status": "resolved", "payload": payload}


def consenting(value: object) -> CanAnswer:
    """Return a policy that answers `value` whatever it is asked."""

    def policy(_actor: str, _record: ApprovalRecord, _answer: ApprovalAnswer) -> object:
        return value

    return policy


class DecideWhoMayAnswerTest(OfflineAsyncTestCase):
    """Deciding who may answer."""

    async def test_refusals_write_nothing(self) -> None:
        """given a pending request and a canAnswer letting editors approve as is only, when
        resumes come with no user, a refused user, an edit, an unknown request, one twice, two
        runs, a 429 start or a non-true consent, then 401, 403, 403, 404, 400, 400, 429 and 403
        write nothing, and an approval runs the tool
        """

        # `can_answer` sees the answer the actor would give: here, editors may approve as is only.
        def approve_only(actor: str, _record: ApprovalRecord, answer: ApprovalAnswer) -> object:
            return actor == "editor" and isinstance(answer, Approved) and answer.input is UNSET

        policy: CanAnswer = approve_only

        def current(actor: str, record: ApprovalRecord, answer: ApprovalAnswer) -> object:
            return policy(actor, record, answer)

        app = Newsroom(current)
        request = await app.interrupted()

        # The actor hook runs before any lookup, so an anonymous caller learns nothing about ids.
        self.assertEqual((await app.resume([approve("no-such-request")])).status, 401)
        # The writer is not an editor: the policy refuses the writer.
        self.assertEqual((await app.resume([approve(request)], "alice")).status, 403)
        # An editor may not edit the input.
        edit = approve(request, {"slug": "final"})
        self.assertEqual((await app.resume([edit], "editor")).status, 403)
        # One unknown request fails the whole resume, even beside a known one.
        mixed = [approve(request), approve("no-such-request")]
        self.assertEqual((await app.resume(mixed, "editor")).status, 404)
        # One resume answers each request once, and only requests of one run.
        twice = [approve(request), approve(request)]
        self.assertEqual((await app.resume(twice, "editor")).status, 400)
        other = await app.interrupted()
        two_runs = [approve(request), approve(other)]
        self.assertEqual((await app.resume(two_runs, "editor")).status, 400)
        # `start` runs after every check, and its response is sent as is.
        app.refuse_resume = status_only(429)
        self.assertEqual((await app.resume([approve(request)], "editor")).status, 429)
        app.refuse_resume = None
        # Only exactly `True` consents: a truthy value refuses.
        consents: list[object] = ["yes", 1, {}]
        for consent in consents:
            policy = consenting(consent)
            self.assertEqual((await app.resume([approve(request)], "editor")).status, 403)
        policy = approve_only
        self.assertEqual(await app.queue("editor"), ["pending", "pending"])
        self.assertEqual(app.ran, [])

        approved = await app.resume([approve(request)], "editor")
        self.assertEqual(approved.status, 200)
        self.assertEqual(app.ran, [{"slug": "draft"}])
        success: JsonValue = {"type": "RUN_FINISHED", "outcome": {"type": "success"}}
        self.assertEqual(shaped(approved.finished, success), success)

    async def test_policy_per_tool(self) -> None:
        """given a policy per tool read asynchronously and an assign that routes by the asking
        actor, when a run asks for both tools, then each reviewer answers their own request,
        answering both as the editor gets 403, the tools run once, and a run without a user ends
        with interrupt_not_recorded
        """
        # The hooks may answer asynchronously, for example from a database. The reference checks
        # the hooks' types here with `expectTypeOf` and `@ts-expect-error` (an `assign` returning
        # a list of users); pyright checks the same annotations of `AguiApprovals` statically,
        # and a test cannot express a type error, so these checks have no runtime counterpart.
        reviewers = {"publish": "editor", "archive": "archivist"}

        async def by_tool(actor: str, record: ApprovalRecord, _answer: ApprovalAnswer) -> object:
            return reviewers.get(record.tool_name or "") == actor

        # `assign` sees the interrupt events and who raised them: interns' requests also go to a
        # mentor.
        def assign(_interrupts: Sequence[Interrupted], ctx: AguiAssignContext) -> RecordOptions:
            if ctx.actor == "intern":
                return RecordOptions(assignees=["editor", "archivist", "mentor"], ttl_ms=86_400_000)
            return RecordOptions(assignees=["editor", "archivist"], ttl_ms=86_400_000)

        app = Newsroom(by_tool, tools=["publish", "archive"], assign=assign)
        publish, archive = await app.requests("intern")
        self.assertEqual(await app.queue("mentor"), ["pending", "pending"])

        # `can_answer` must consent to every entry, awaited: the editor may not archive.
        both = [approve(publish), approve(archive)]
        self.assertEqual((await app.resume(both, "editor")).status, 403)
        self.assertEqual(await app.queue("editor"), ["pending", "pending"])

        # Each reviewer answers their own request; the run goes on once both are answered.
        partial = await app.resume([approve(publish)], "editor")
        waiting: JsonValue = {"outcome": {"type": "interrupt", "interrupts": [{"id": archive}]}}
        self.assertEqual(shaped(partial.finished, waiting), waiting)
        self.assertEqual(app.ran, [])
        final = await app.resume([approve(archive)], "archivist")
        success: JsonValue = {"outcome": {"type": "success"}}
        self.assertEqual(shaped(final.finished, success), success)
        self.assertEqual(app.ran, [{"slug": "draft"}, {"slug": "draft"}])

        # Without a user, nobody could be asked: nothing is recorded and the run says so.
        anonymous = await app.post()
        failed: JsonValue = {"type": "RUN_ERROR", "code": "interrupt_not_recorded"}
        self.assertEqual(shaped(anonymous.finished, failed), failed)
        self.assertEqual(await app.queue("editor"), [])

    async def test_malformed_answers(self) -> None:
        """given a pending request, when the browser sends a malformed answer (an approval with
        another key, a denial whose reason is not text, a form answer on a tool approval), then
        each gets 400 before canAnswer is asked, the request stays pending, and nothing runs
        """
        consulted: list[str] = []

        def editors(actor: str, _record: ApprovalRecord, _answer: ApprovalAnswer) -> object:
            consulted.append(actor)
            return actor == "editor"

        app = Newsroom(editors)
        request = await app.interrupted()
        malformed: list[JsonValue] = [
            {"answer": "approved", "reason": "Looks fine."},
            {"answer": "denied", "reason": 42},
            {"action": "decline"},
            {"slug": "draft"},
        ]

        for payload in malformed:
            entry: JsonValue = {"interruptId": request, "status": "resolved", "payload": payload}
            response = await app.resume([entry], "editor")
            self.assertEqual(response.status, 400)

        self.assertEqual(consulted, [])
        self.assertEqual(await app.queue("editor"), ["pending"])
        self.assertEqual(app.ran, [])

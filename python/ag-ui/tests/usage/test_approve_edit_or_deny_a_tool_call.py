# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/elysia/test/usage/approve-edit-or-deny-a-tool-call.test.ts
"""Task: approve, edit or deny a tool call that waits for a human, through an AG-UI resume.

The router built by `agui_router` with `AguiApprovals` records each interrupt on the approval
desk, and a resume posted to the agent's route answers it. The README describes the routes and
the resume: https://github.com/belenos-org/lugos/tree/main/python/ag-ui/README.md
This file shows an edited input, a denial with a reason, a cancelled request, a request past its
time to live, and the per-run context and model a resume needs.
"""

import json
from collections.abc import AsyncIterator, Sequence
from dataclasses import dataclass, field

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
    ModelPort,
    ModelStreamPart,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolMessage,
    define_agent,
    part_to_json,
)
from lugos.hitl import RecordOptions, create_approvals, memory_approval_store
from lugos.testing import FakeModel, OfflineAsyncTestCase, fake_model

Frame = dict[str, JsonValue]
DAY = 86_400_000


@dataclass(frozen=True, slots=True)
class User:
    """The run's context: who started or resumed it."""

    user: str


@dataclass(frozen=True, slots=True)
class Posted:
    """A response as the browser reads it: its status, its frames and the last one."""

    status: int
    frames: list[Frame]
    finished: Frame | None
    tool_results: list[JsonValue] = field(default_factory=list[JsonValue])
    model: FakeModel | None = None


async def nothing() -> AsyncIterator[bytes]:
    """Stream an empty body."""
    for chunk in ():
        yield chunk


def shaped(actual: JsonValue, like: JsonValue) -> JsonValue:
    """Return `actual` cut to the keys of `like`, so that equality reads as `toMatchObject`."""
    if isinstance(actual, dict) and isinstance(like, dict):
        return {key: shaped(actual[key], like[key]) for key in like if key in actual}
    if isinstance(actual, list) and isinstance(like, list) and len(actual) == len(like):
        return [shaped(value, pattern) for value, pattern in zip(actual, like, strict=True)]
    return actual


def interrupt_ids(frame: Frame | None) -> list[str]:
    """Return the request ids the interrupt outcome of `frame` lists."""
    outcome = None if frame is None else frame.get("outcome")
    interrupts = outcome.get("interrupts") if isinstance(outcome, dict) else None
    if not isinstance(interrupts, list):
        return []
    return [str(each["id"]) for each in interrupts if isinstance(each, dict)]


class Newsroom:
    """The application: a writer agent served under the route name `newsroom`."""

    def __init__(self) -> None:
        """Build the router; the server's clock reads 2200-01-01T00:00:00.007Z."""
        # 2200-01-01T00:00:00.007Z, so the expiry shows its milliseconds.
        self.time = 7_258_118_400_007
        self.published: list[dict[str, JsonValue]] = []
        self.consulted: list[str] = []  # the actors `can_answer` was asked about
        # The models of the next runs, in order: the new run's, then its resume's.
        self.models: list[ModelPort] = []

        def execute(value: JsonValue, ctx: ToolContext) -> JsonValue:
            slug = value.get("slug", "") if isinstance(value, dict) else ""
            by = ctx.context.user if isinstance(ctx.context, User) else ""
            self.published.append({"slug": slug, "by": by})
            return {"published": slug}

        publish: Tool[JsonValue] = Tool(
            name="publish",
            description="Publish an article.",
            input_schema={"type": "object", "properties": {"slug": {"type": "string"}}},
            effect="write",
            needs_approval=True,
            execute=execute,
        )
        # The agent's own model has no script: each run gets the model `start` returns.
        writer = define_agent(
            name="writer", model=fake_model([]), tools=[publish], budget=Budget(max_steps=4)
        )

        # A resumed run inherits neither context nor model: `start` gives them again.
        def start(ctx: AguiStartContext) -> AguiStart:
            model = self.models.pop(0) if self.models else None
            user = ctx.request.headers.get("x-user")
            context = User("anonymous" if user is None else user)
            if ctx.resuming:
                return AguiStart(context=context, model=model)
            return AguiStart(input="Publish the harbour article.", context=context, model=model)

        def actor(request: HttpRequest) -> str | HttpResponse:
            user = request.headers.get("x-user")
            return HttpResponse(status=401, headers={}, body=nothing()) if user is None else user

        # Two reviewers: the editor and the chief editor.
        def can_answer(actor: str, _record: ApprovalRecord, _answer: ApprovalAnswer) -> object:
            self.consulted.append(actor)
            return actor in ("editor", "chief")

        def assign(_events: Sequence[Interrupted], _ctx: AguiAssignContext) -> RecordOptions:
            return RecordOptions(assignees=["editor"], ttl_ms=DAY)

        # The route name is the application's; the run remembers its agent, `writer`.
        self.serve = agui_router(
            agents={"newsroom": writer},
            start=start,
            approvals=AguiApprovals(
                desk=create_approvals(store=memory_approval_store(), clock=self),
                actor=actor,
                can_answer=can_answer,
                assign=assign,
            ),
        )

    def now(self) -> int:
        """Read the server's clock."""
        return self.time

    def later(self, ms: int) -> None:
        """Move the server's clock by `ms`."""
        self.time += ms

    async def post(self, user: str, **fields: JsonValue) -> Posted:
        """Post a run body with `fields` as `user`; read its frames when it succeeded."""
        body: dict[str, JsonValue] = {
            "threadId": "t1",
            "runId": "r",
            "messages": [],
            "tools": [],
            "context": [],
        }
        request = HttpRequest(
            url="http://localhost/agents/newsroom/runs",
            method="POST",
            headers={"content-type": "application/json", "x-user": user},
            body=json.dumps({**body, **fields}).encode(),
        )
        response = await self.serve(request, AbortController().signal)
        ok = 200 <= response.status < 300
        text = b"".join([chunk async for chunk in response.body]).decode() if ok else ""
        frames: list[Frame] = []
        for frame in text.split("\n\n"):
            if frame != "":
                value: JsonValue = json.loads(frame[len("data: ") :])
                assert isinstance(value, dict)
                frames.append(value)
        return Posted(
            status=response.status, frames=frames, finished=frames[-1] if frames else None
        )

    async def interrupted(self, *slugs: str) -> tuple[Posted, list[str]]:
        """Start a run whose model asks to publish each slug, one tool call each.

        The tool calls are `call-1`, `call-2`…; return the run and the request ids its interrupt
        lists.
        """
        calls: list[ModelStreamPart] = [
            ToolCall(call_id=f"call-{index + 1}", name="publish", input=json.dumps({"slug": slug}))
            for index, slug in enumerate(slugs)
        ]
        calls.append(FinishPart(finish_reason=FinishReason(unified="tool-calls")))
        self.models.append(fake_model([calls]))
        run = await self.post("alice", runId="browser-run-1")
        return run, interrupt_ids(run.finished)

    async def resume(self, *entries: JsonValue) -> Posted:
        """Resume as the editor with `entries`; the resumed model replies once and records what
        it saw.
        """
        model = fake_model(
            [
                [
                    TextDeltaPart(delta="Noted."),
                    FinishPart(finish_reason=FinishReason(unified="stop")),
                ]
            ]
        )
        self.models.append(model)
        resumed = await self.post("editor", runId="browser-run-2", resume=list(entries))
        results: list[JsonValue] = [
            part_to_json(result)
            for request in model.requests
            for message in request.messages
            if isinstance(message, ToolMessage)
            for result in message.content
        ]
        return Posted(
            status=resumed.status,
            frames=resumed.frames,
            finished=resumed.finished,
            tool_results=results,
            model=model,
        )


class ApproveEditOrDenyAToolCallTest(OfflineAsyncTestCase):
    """Approving, editing or denying a tool call."""

    async def test_denied_cancelled_or_expired(self) -> None:
        """given an interrupted run, when the editor denies it with a reason, cancels it, or
        approves it past its time to live, then the tool never runs and the model receives a
        denied result whose message is the reason, cancelled, or expired
        """
        approved: dict[str, JsonValue] = {"status": "resolved", "payload": {"answer": "approved"}}
        answers: list[tuple[dict[str, JsonValue], str, int]] = [
            (
                {
                    "status": "resolved",
                    "payload": {"answer": "denied", "reason": "Embargo until Monday."},
                },
                "Embargo until Monday.",
                0,
            ),
            ({"status": "cancelled"}, "cancelled", 0),
            # A request past its time to live resumes as denied, whatever the answer.
            (approved, "expired", DAY + 1),
        ]
        for answer, message, wait in answers:
            with self.subTest(message=message):
                app = Newsroom()
                _, ids = await app.interrupted("harbour-festival")
                app.later(wait)

                resumed = await app.resume({"interruptId": ids[0], **answer})

                self.assertEqual(resumed.status, 200)
                self.assertEqual(app.published, [])
                denied: JsonValue = [
                    {
                        "type": "tool-result",
                        "callId": "call-1",
                        "name": "publish",
                        "kind": "denied",
                        "output": {"code": "denied", "message": message},
                    }
                ]
                self.assertEqual(shaped(resumed.tool_results, denied), denied)
                success: JsonValue = {"outcome": {"type": "success"}}
                self.assertEqual(shaped(resumed.finished, success), success)

    async def test_edited_then_resent(self) -> None:
        """given a run that asks to publish two articles, when the editor approves the first with
        an edited input, then the chief editor, the editor with that input changed inside a list,
        and the editor as given resend it, then all but the last resend get 409 before
        canAnswer, and the last runs both tool calls
        """
        app = Newsroom()
        run, ids = await app.interrupted("harbour-festval", "market-day")
        first, second = ids
        expires_at = "2200-01-02T00:00:00.007Z"
        both: JsonValue = {
            "type": "RUN_FINISHED",
            "outcome": {
                "type": "interrupt",
                "interrupts": [
                    {"id": first, "expiresAt": expires_at},
                    {"id": second, "expiresAt": expires_at},
                ],
            },
        }
        self.assertEqual(shaped(run.finished, both), both)
        self.assertEqual(app.published, [])  # nothing runs before a human answers
        edited: dict[str, JsonValue] = {
            "interruptId": first,
            "status": "resolved",
            # The typo fixed, and tags added.
            "payload": {
                "answer": "approved",
                "input": {"slug": "harbour-festival", "tags": ["harbour", "summer"]},
            },
        }

        partial = await app.resume(edited)

        # Nothing runs until every request of the run is answered.
        waiting: JsonValue = {
            "type": "RUN_FINISHED",
            "outcome": {
                "type": "interrupt",
                "interrupts": [{"id": second, "expiresAt": expires_at}],
            },
        }
        self.assertEqual(shaped(partial.finished, waiting), waiting)
        assert partial.model is not None
        self.assertEqual(partial.model.requests, ())
        self.assertEqual(app.published, [])

        # A client restored from the queue sends every answer: an answer repeated unchanged is
        # fine, but only from the reviewer who gave it. The chief editor contradicts the editor's
        # answer.
        approved: JsonValue = {
            "interruptId": second,
            "status": "resolved",
            "payload": {"answer": "approved"},
        }
        chief = await app.post("chief", runId="browser-run-3", resume=[edited, approved])
        self.assertEqual(chief.status, 409)
        self.assertNotIn("chief", app.consulted)  # refused before the policy is asked
        self.assertEqual(app.published, [])

        # The editor's answer sent again with another input is another answer, even when the
        # inputs differ only inside a list: fewer tags, an object for the list, a list for the
        # whole input.
        asked = len(app.consulted)
        changed: list[JsonValue] = [
            {"slug": "harbour-festival", "tags": ["harbour"]},
            {"slug": "harbour-festival", "tags": {"0": "harbour", "1": "summer"}},
            ["harbour-festival", ["harbour", "summer"]],
        ]
        for value in changed:
            resend: JsonValue = {**edited, "payload": {"answer": "approved", "input": value}}
            refused = await app.post("editor", runId="browser-run-4", resume=[resend, approved])
            self.assertEqual(refused.status, 409)
        self.assertEqual(len(app.consulted), asked)  # refused before the policy is asked
        self.assertEqual(app.published, [])

        final = await app.resume(edited, approved)

        self.assertEqual(final.status, 200)
        self.assertEqual(
            app.published,
            [
                {"slug": "harbour-festival", "by": "editor"},
                {"slug": "market-day", "by": "editor"},
            ],
        )
        success: JsonValue = {"outcome": {"type": "success"}}
        self.assertEqual(shaped(final.finished, success), success)

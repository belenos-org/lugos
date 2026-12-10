# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/elysia/test/usage/ask-the-user-through-a-form.test.ts
"""Task: let the model ask the user a question through a form, and take the answer as a resume.

The question is an elicitation, from `ask_tool()` of lugos-hitl, served by `agui_router` with
`AguiApprovals`. The interrupt has `reason: 'elicitation'`; its asker answers with MCP's
`ElicitResult`: `{action: 'accept', content}`, `{action: 'decline'}` or `{action: 'cancel'}`. The
README describes it: https://github.com/belenos-org/lugos/tree/main/python/ag-ui/README.md
"""

import json
from collections.abc import AsyncIterator, Sequence
from dataclasses import dataclass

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
    ToolCall,
    define_agent,
)
from lugos.hitl import RecordOptions, ask_tool, create_approvals, memory_approval_store
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock

Frame = dict[str, JsonValue]

FORM: dict[str, JsonValue] = {
    "type": "object",
    "properties": {
        "title": {"type": "string", "minLength": 1},
        "copies": {"type": "integer", "minimum": 1},
    },
    "required": ["title", "copies"],
}
"""The MCP form the model asks with: a required title and a required number of copies."""


def compact(value: JsonValue) -> str:
    """Return `value` as `JSON.stringify` writes it."""
    return json.dumps(value, separators=(",", ":"))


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


@dataclass(frozen=True, slots=True)
class Posted:
    """A response as the browser reads it: its status, its frames and the last one."""

    status: int
    frames: list[Frame]
    finished: Frame | None

    def interrupt_id(self) -> str:
        """Return the id of the first interrupt the last frame lists, or ''."""
        outcome = None if self.finished is None else self.finished.get("outcome")
        interrupts = outcome.get("interrupts") if isinstance(outcome, dict) else None
        first = interrupts[0] if isinstance(interrupts, list) and interrupts else None
        return str(first["id"]) if isinstance(first, dict) else ""

    def tool_results(self) -> list[JsonValue]:
        """Return the tool results the model received after the answer."""
        return [frame["content"] for frame in self.frames if frame["type"] == "TOOL_CALL_RESULT"]


class Bookshop:
    """A bookshop app whose model asks which book to order, then thanks the user."""

    def __init__(self) -> None:
        """Build the router."""
        self.consulted: list[str] = []
        assistant = define_agent(
            name="assistant",
            model=fake_model(
                [
                    [
                        ToolCall(
                            call_id="call-ask",
                            name="ask",
                            input=compact(
                                {
                                    "message": "Which book, and how many copies?",
                                    "requestedSchema": FORM,
                                }
                            ),
                        ),
                        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                    ],
                    [
                        TextDeltaPart(delta="Thank you."),
                        FinishPart(finish_reason=FinishReason(unified="stop")),
                    ],
                ]
            ),
            tools=[ask_tool()],
            budget=Budget(max_steps=4),
        )

        def start(ctx: AguiStartContext) -> AguiStart:
            return AguiStart() if ctx.resuming else AguiStart(input="I want to order a book.")

        def actor(request: HttpRequest) -> str | HttpResponse:
            user = request.headers.get("x-user")
            return HttpResponse(status=401, headers={}, body=nothing()) if user is None else user

        # The application's policy, asked only once every check of the answer has passed.
        def can_answer(actor: str, _record: ApprovalRecord, _answer: ApprovalAnswer) -> object:
            self.consulted.append(actor)
            return True

        # Tool approvals go to editors; a question goes to its asker, whatever this returns.
        def assign(_events: Sequence[Interrupted], _ctx: AguiAssignContext) -> RecordOptions:
            return RecordOptions(assignees=["editor"], ttl_ms=3_600_000)

        self.serve = agui_router(
            agents={"assistant": assistant},
            start=start,
            approvals=AguiApprovals(
                desk=create_approvals(store=memory_approval_store(), clock=fixed_clock(0)),
                actor=actor,
                can_answer=can_answer,
                assign=assign,
            ),
        )

    async def post(self, user: str, **fields: JsonValue) -> Posted:
        """Post a run body with `fields` as `user`; read its frames when it succeeded."""
        body: dict[str, JsonValue] = {
            "threadId": "t",
            "runId": "r",
            "messages": [],
            "tools": [],
            "context": [],
        }
        request = HttpRequest(
            url="http://localhost/agents/assistant/runs",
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

    async def answer(self, user: str, interrupt_id: str, entry: dict[str, JsonValue]) -> Posted:
        """Resume as `user` with one entry answering `interrupt_id`."""
        return await self.post(user, resume=[{"interruptId": interrupt_id, **entry}])

    async def queue(self, user: str) -> JsonValue:
        """Return `user`'s queue as JSON."""
        request = HttpRequest(url="http://localhost/approvals", headers={"x-user": user})
        response = await self.serve(request, AbortController().signal)
        value: JsonValue = json.loads(b"".join([chunk async for chunk in response.body]))
        return value


def accept(content: JsonValue) -> dict[str, JsonValue]:
    """Return a resume entry that accepts the form with `content`."""
    return {"status": "resolved", "payload": {"action": "accept", "content": content}}


class AskTheUserThroughAFormTest(OfflineAsyncTestCase):
    """Asking the user through a form."""

    async def test_form(self) -> None:
        """given an agent with askTool, when alice’s run asks a question and alice accepts,
        declines or cancels, then the interrupt is for alice alone, others get 403, bad content
        and non-ElicitResult answers get 400 before canAnswer, and the model gets the content or
        a denied result
        """  # noqa: RUF002 (the reference title's apostrophes, verbatim)
        shop = Bookshop()

        run = await shop.post("alice")

        asked: JsonValue = {
            "type": "RUN_FINISHED",
            "outcome": {
                "type": "interrupt",
                "interrupts": [
                    {"reason": "elicitation", "message": "Which book, and how many copies?"}
                ],
            },
        }
        self.assertEqual(shaped(run.finished, asked), asked)
        queue = await shop.queue("alice")
        question = run.interrupt_id()
        # The question is assigned to its asker, not to assign's editors.
        mine: JsonValue = [{"requestId": question, "assignees": ["alice"], "status": "pending"}]
        self.assertEqual(shaped(queue, mine), mine)

        # Only the asker may answer, even when can_answer would consent.
        dune = accept({"title": "Dune", "copies": 2})
        self.assertEqual((await shop.answer("editor", question, dune)).status, 403)
        # The content is checked against the form: `copies` must be an integer.
        text_copies = accept({"title": "Dune", "copies": "2"})
        self.assertEqual((await shop.answer("alice", question, text_copies)).status, 400)

        # The answer is MCP's ElicitResult and nothing else: a decline with content, the bare
        # content, or a tool approval's payload get 400.
        malformed: list[JsonValue] = [
            {"action": "decline", "content": {"title": "Dune", "copies": 2}},
            {"title": "Dune", "copies": 2},
            {"answer": "approved"},
        ]
        for payload in malformed:
            entry: dict[str, JsonValue] = {"status": "resolved", "payload": payload}
            self.assertEqual((await shop.answer("alice", question, entry)).status, 400)

        self.assertEqual(shop.consulted, [])  # all refused before the policy is asked

        answered = await shop.answer("alice", question, dune)

        self.assertEqual(answered.status, 200)
        self.assertEqual(
            answered.tool_results(),
            [compact({"action": "accept", "content": {"title": "Dune", "copies": 2}})],
        )
        success: JsonValue = {"outcome": {"type": "success"}}
        self.assertEqual(shaped(answered.finished, success), success)

        # The user may also decline the question, cancel it, or cancel the whole interrupt: the
        # run goes on and the model receives a denied result.
        answers: list[tuple[dict[str, JsonValue], str]] = [
            ({"status": "resolved", "payload": {"action": "decline"}}, "declined"),
            ({"status": "resolved", "payload": {"action": "cancel"}}, "cancelled"),
            ({"status": "cancelled"}, "cancelled"),
        ]
        for entry, message in answers:
            with self.subTest(entry=entry):
                other = Bookshop()
                pending = await other.post("alice")

                reply = await other.answer("alice", pending.interrupt_id(), entry)

                self.assertEqual(
                    reply.tool_results(), [compact({"code": "denied", "message": message})]
                )
                self.assertEqual(shaped(reply.finished, success), success)

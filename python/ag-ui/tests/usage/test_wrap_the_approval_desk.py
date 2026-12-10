# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/elysia/test/usage/wrap-the-approval-desk.test.ts
"""Task: give the router an approval desk of your own, and know what the browser gets when it
refuses an answer.

Here the desk is `create_approvals()` with some methods replaced by a rule of the newsroom (a
subclass of `ApprovalDesk` that overrides them works the same). The router writes answers
through `desk.answer` only after every other check, and a desk outcome other than `ok` or
`expired` stops the resume with its status, before the run is claimed: `forbidden` 403, `invalid`
400, `missing` 404, `conflict` 409. A desk that no longer holds the run's state when the router
asks for its resume options gives 404. The README's status table:
https://github.com/belenos-org/lugos/tree/main/python/ag-ui/README.md
"""

import json
from collections.abc import AsyncIterator, Callable, Sequence

from lugos.ag_ui import AguiApprovals, AguiAssignContext, AguiStart, AguiStartContext, agui_router
from lugos.core import (
    AbortController,
    ApprovalAnswer,
    ApprovalRecord,
    Budget,
    Denied,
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
from lugos.hitl import (
    AnswerInput,
    AnswerOutcome,
    ApprovalDesk,
    RecordOptions,
    ResumeReadiness,
    ResumeUnavailable,
    create_approvals,
    memory_approval_store,
)
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock


async def nothing() -> AsyncIterator[bytes]:
    """Stream an empty body."""
    for chunk in ():
        yield chunk


class Newsroom:
    """A newsroom whose desk is `wrap(create_approvals(...))`; its routes, and what ran."""

    def __init__(self, wrap: Callable[[ApprovalDesk], ApprovalDesk]) -> None:
        """Build the router over the wrapped desk."""
        self.ran: list[JsonValue] = []

        def execute(value: JsonValue, _ctx: ToolContext) -> JsonValue:
            self.ran.append(value)
            return "published"

        publish: Tool[JsonValue] = Tool(
            name="publish",
            description="Publish an article.",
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
                        ToolCall(call_id="call-1", name="publish", input='{"slug":"harbour"}'),
                        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                    ],
                    [
                        TextDeltaPart(delta="Published."),
                        FinishPart(finish_reason=FinishReason(unified="stop")),
                    ],
                ]
            ),
            tools=[publish],
            budget=Budget(max_steps=4),
        )
        self.desk = wrap(create_approvals(store=memory_approval_store(), clock=fixed_clock(0)))

        def start(_ctx: AguiStartContext) -> AguiStart:
            return AguiStart(input="Publish the harbour article.")

        def actor(request: HttpRequest) -> str | HttpResponse:
            user = request.headers.get("x-user")
            return HttpResponse(status=401, headers={}, body=nothing()) if user is None else user

        def can_answer(actor: str, _record: ApprovalRecord, _answer: ApprovalAnswer) -> object:
            return actor == "editor"

        def assign(_events: Sequence[Interrupted], _ctx: AguiAssignContext) -> RecordOptions:
            return RecordOptions(assignees=["editor"], ttl_ms=86_400_000)

        self.serve = agui_router(
            agents={"writer": writer},
            start=start,
            approvals=AguiApprovals(
                desk=self.desk, actor=actor, can_answer=can_answer, assign=assign
            ),
        )

    async def post(self, **fields: JsonValue) -> HttpResponse:
        """Post a run body with `fields` as the editor."""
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
            headers={"content-type": "application/json", "x-user": "editor"},
            body=json.dumps({**body, **fields}).encode(),
        )
        return await self.serve(request, AbortController().signal)

    async def interrupted(self) -> str:
        """Start a run that waits for approval; return the request id."""
        await read_text(await self.post())
        pending = await self.desk.queue("editor")
        return pending[0].request_id if pending else ""

    async def approve(self, interrupt_id: str) -> HttpResponse:
        """Resume approving `interrupt_id`."""
        entry: JsonValue = {
            "interruptId": interrupt_id,
            "status": "resolved",
            "payload": {"answer": "approved"},
        }
        return await self.post(resume=[entry])

    async def status_of(self, request_id: str) -> str | None:
        """Return the status of the request as the desk reads it, None when it is gone."""
        record = await self.desk.get(request_id)
        return None if record is None else record.status


async def read_text(response: HttpResponse) -> str:
    """Read the whole body as text."""
    return b"".join([chunk async for chunk in response.body]).decode()


def refusing(outcome: AnswerOutcome) -> Callable[[ApprovalDesk], ApprovalDesk]:
    """Return a wrap whose desk answers every answer with `outcome`."""

    def wrap(desk: ApprovalDesk) -> ApprovalDesk:
        async def answer(request_id: str, input: AnswerInput) -> AnswerOutcome:
            del request_id, input
            return outcome

        desk.answer = answer
        return desk

    return wrap


class WrapTheApprovalDeskTest(OfflineAsyncTestCase):
    """Wrapping the approval desk."""

    async def test_desk_refusals(self) -> None:
        """given a desk wrapped with a publishing freeze that refuses every answer as forbidden,
        desks that refuse an answer as invalid, find the record gone (missing) or meet another
        writer first (conflict), and a desk that no longer holds the run’s state, when the editor
        approves, then 403, 400, 404, 409 and 404 with nothing run; once the freeze is lifted,
        the same approval runs the tool
        """  # noqa: RUF002 (the reference title's apostrophes, verbatim)
        frozen = True

        def freeze(desk: ApprovalDesk) -> ApprovalDesk:
            inner = desk.answer

            async def answer(request_id: str, input: AnswerInput) -> AnswerOutcome:
                return AnswerOutcome(kind="forbidden") if frozen else await inner(request_id, input)

            desk.answer = answer
            return desk

        shop = Newsroom(freeze)
        request = await shop.interrupted()

        self.assertEqual((await shop.approve(request)).status, 403)
        self.assertEqual(await shop.status_of(request), "pending")
        self.assertEqual(shop.ran, [])

        frozen = False
        approved = await shop.approve(request)

        self.assertEqual(approved.status, 200)
        self.assertIn('"outcome":{"type":"success"}', await read_text(approved))
        self.assertEqual(shop.ran, [{"slug": "harbour"}])

        # Other refusals a desk may give, each with its status.
        refusals = [(AnswerOutcome(kind="invalid"), 400), (AnswerOutcome(kind="missing"), 404)]
        for outcome, status in refusals:
            with self.subTest(kind=outcome.kind):
                refused = Newsroom(refusing(outcome))
                pending = await refused.interrupted()

                self.assertEqual((await refused.approve(pending)).status, status)
                self.assertEqual(await refused.status_of(pending), "pending")
                self.assertEqual(refused.ran, [])

        # Another reviewer denies the request between the router's checks and its write.
        def race(desk: ApprovalDesk) -> ApprovalDesk:
            inner = desk.answer

            async def answer(request_id: str, input: AnswerInput) -> AnswerOutcome:
                await inner(request_id, AnswerInput(actor="chief", answer=Denied(reason="No.")))
                return await inner(request_id, input)

            desk.answer = answer
            return desk

        raced = Newsroom(race)
        denied = await raced.interrupted()

        self.assertEqual((await raced.approve(denied)).status, 409)
        record = await raced.desk.get(denied)
        self.assertEqual(
            None if record is None else (record.status, record.answered_by), ("denied", "chief")
        )
        self.assertEqual(raced.ran, [])

        # The desk no longer holds the run's state when the router asks for its resume options.
        def forget(desk: ApprovalDesk) -> ApprovalDesk:
            async def resume_options(run_id: str, *, agent: str | None = None) -> ResumeReadiness:
                del run_id, agent
                return ResumeUnavailable(reason="missing")

            desk.resume_options = resume_options
            return desk

        lost = Newsroom(forget)
        orphan = await lost.interrupted()

        self.assertEqual((await lost.approve(orphan)).status, 404)
        self.assertEqual(lost.ran, [])

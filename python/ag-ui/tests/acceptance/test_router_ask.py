# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/elysia/test/acceptance/ask.test.ts
"""Elicitation through the router (ADR 0007, section 4): FR-ASK6, FR-ASK7 and FR-ASK9.

An `ask` call interrupts; its asker answers with MCP's `ElicitResult` through a resume, and every
invalid or foreign answer is refused before anything is written or claimed. Where the reference
drives the official client, these tests post the raw requests that client sends, the resume
entries built by hand as `buildResumeArray` builds them.
"""

from collections.abc import Sequence

from lugos.ag_ui import AguiAssignContext
from lugos.core import (
    AbortController,
    ApprovalAnswer,
    ApprovalRecord,
    HttpRequest,
    Interrupted,
    JsonValue,
    event_to_json,
)
from lugos.hitl import RecordOptions
from lugos.testing import OfflineAsyncTestCase

from ..support.router import (
    ASK,
    CONTENT,
    DAY,
    FORM,
    Harness,
    assert_matches,
    call_turn,
    frames_of,
    new_run_body,
    raw_request,
    resolved,
    response_of,
    tool_results_seen,
)

RESPONSE_SCHEMA: JsonValue = {
    "oneOf": [
        {
            "type": "object",
            "properties": {"action": {"const": "accept"}, "content": FORM},
            "required": ["action", "content"],
            "additionalProperties": False,
        },
        {
            "type": "object",
            "properties": {"action": {"enum": ["decline", "cancel"]}},
            "required": ["action"],
            "additionalProperties": False,
        },
    ],
}
"""The `responseSchema` of an elicitation interrupt for `FORM` (ADR 0007, section 4)."""

ANSWER: dict[str, JsonValue] = {"text": "Two paper copies of Dune."}


def _by_tool(records: Sequence[ApprovalRecord]) -> dict[str | None, str]:
    """Return the request ids of `records`, by tool name."""
    return {record.tool_name: record.request_id for record in records}


def _accept(content: JsonValue) -> JsonValue:
    return {"action": "accept", "content": content}


def _yes(_actor: str, _record: ApprovalRecord, _answer: ApprovalAnswer) -> bool:
    return True


class AskTest(OfflineAsyncTestCase):
    """FR-ASK6, FR-ASK7 and FR-ASK9: elicitations answered through resumes."""

    async def test_fr_ask6(self) -> None:
        """FR-ASK6: given the plugin with approvals (memory store, fixed clock at 2200-01-01,
        canAnswer true) and an agent with askTool() and endOn: 'answer'; a run interrupted by
        ask; a run interrupted by a tool approval; a run whose reply calls ask and a tool that
        needs approval, when the client resumes the first, as its asker, with { action:
        'accept', content } valid against the schema; raw resumes send a bare content object,
        content with a wrong type, a missing required property, an extra property, a value
        outside an enum, and an { answer: 'approved' } payload; and, for the approval request,
        { action: 'accept', content }; the third run is resumed with an answer to its approval
        request only, then the valid resume runs ask once, the model receives { action:
        'accept', content }, and the run ends with success and the answer value as result; each
        invalid resume gets 400; the records stay pending, the runs are not claimed and no tool
        runs; the partial resume streams an interrupt outcome listing the pending elicitation
        with reason: 'elicitation' and its responseSchema
        """
        h = Harness(ask=True)
        h.policy.can_answer = _yes

        h.next(call_turn(("ask", ASK)))
        first = await h.new_run("r1")
        assert_matches(
            first.frames[-1],
            {
                "type": "RUN_FINISHED",
                "outcome": {"type": "interrupt", "interrupts": [{"reason": "elicitation"}]},
            },
        )
        h.next(call_turn(("publish", {"text": "draft"})))
        await h.new_run("r2")
        ids = _by_tool(h.records())
        ask, publish = ids["ask"], ids["publish"]

        invalid: list[tuple[str, JsonValue]] = [
            (ask, CONTENT),
            (ask, _accept({**CONTENT, "copies": "2"})),
            (ask, _accept({"copies": 2})),
            (ask, _accept({**CONTENT, "note": "extra"})),
            (ask, _accept({**CONTENT, "format": "scroll"})),
            (ask, {"answer": "approved"}),
            (publish, _accept(CONTENT)),
        ]
        statuses: list[int] = []
        for request_id, payload in invalid:
            actor = "author" if request_id == ask else "editor"
            statuses.append((await h.resume([resolved(request_id, payload)], actor=actor)).status)
        self.assertEqual(statuses, [400] * len(invalid))
        self.assertEqual([record.status for record in h.records()], ["pending", "pending"])
        self.assertEqual(h.claimed(), [False, False])
        self.assertEqual(h.log.started, [])

        # The client's resume: one entry per pending interrupt of r1, the ask accepted.
        resumed = h.next(call_turn(("answer", ANSWER)))
        second = await frames_of(
            await h.resume([resolved(ask, _accept(CONTENT))], actor="author", run_id="r1b")
        )
        self.assertEqual(h.log.started, ["ask"])
        self.assertEqual(
            tool_results_seen(resumed)["call-ask"],
            ("value", {"action": "accept", "content": CONTENT}),
        )
        assert_matches(
            second.frames[-1],
            {"type": "RUN_FINISHED", "outcome": {"type": "success"}, "result": ANSWER},
        )

        h.next(call_turn(("ask", ASK), ("publish", {"text": "draft"})))
        await h.new_run("r3")
        third = _by_tool(h.records()[-2:])
        partial = await frames_of(await h.resume([resolved(third["publish"])]))
        assert_matches(
            partial.finished,
            {
                "outcome": {
                    "type": "interrupt",
                    "interrupts": [
                        {
                            "id": third["ask"],
                            "reason": "elicitation",
                            "responseSchema": RESPONSE_SCHEMA,
                        }
                    ],
                }
            },
        )
        self.assertEqual(h.log.started, ["ask"])

    async def test_fr_ask7(self) -> None:
        """FR-ASK7: given the run of FR-ASK6 interrupted by ask, when its asker resumes it with {
        action: 'decline' }, with { action: 'cancel' } and with status cancelled, then each
        resume runs; the model receives a denied result with message declined, cancelled and
        cancelled; the records are denied with action decline, cancel and cancel and those
        reasons; ask's execute never runs
        """
        h = Harness(ask=True)
        h.policy.can_answer = _yes
        entries: list[JsonValue] = [
            {"status": "resolved", "payload": {"action": "decline"}},
            {"status": "resolved", "payload": {"action": "cancel"}},
            {"status": "cancelled"},
        ]
        seen: list[tuple[str, JsonValue]] = []
        outcomes: list[JsonValue] = []
        for index, entry in enumerate(entries):
            assert isinstance(entry, dict)
            h.next(call_turn(("ask", ASK)))
            interrupt = (await h.new_run(f"r{index}")).interrupts[0]
            model = h.next(call_turn(("answer", ANSWER)))
            resumed = await frames_of(
                await h.resume([{"interruptId": interrupt, **entry}], actor="author")
            )
            finished = resumed.finished
            outcomes.append(None if finished is None else finished.get("outcome"))
            seen.append(tool_results_seen(model)["call-ask"])
        self.assertEqual(outcomes, [{"type": "success"}] * len(entries))
        self.assertEqual(
            seen,
            [
                ("denied", {"code": "denied", "message": message})
                for message in ("declined", "cancelled", "cancelled")
            ],
        )
        self.assertEqual(
            [(record.status, record.action, record.reason) for record in h.records()],
            [
                ("denied", "decline", "declined"),
                ("denied", "cancel", "cancelled"),
                ("denied", "cancel", "cancelled"),
            ],
        )
        self.assertEqual(h.log.started, [])

    async def test_fr_ask9(self) -> None:
        """FR-ASK9: given the plugin with approvals whose actor hook reads a request header,
        whose assign records its arguments and returns ['editor'], and whose canAnswer always
        returns true; alice runs an agent whose reply calls ask and a write tool that needs
        approval; a second app, the same but with an actor hook that returns a 401 Response,
        when the run interrupts; raw resumes answer the elicitation as bob, then as alice; in the
        second app, a run interrupts with ask, then assign receives the interrupt events and {
        request, actor: 'alice' } of the run's request; the elicitation record's assignees are
        ['alice'] and the approval record's ['editor']; bob's resume gets 403: both records stay
        pending, the run is not claimed and no tool runs; alice's resume runs ask; the 401 run
        ends with RUN_ERROR code interrupt_not_recorded, and nothing is recorded
        """
        h = Harness(ask=True)
        assigned: list[tuple[Sequence[Interrupted], HttpRequest, str]] = []

        def assign(events: Sequence[Interrupted], ctx: AguiAssignContext) -> RecordOptions:
            assigned.append((events, ctx.request, ctx.actor))
            return RecordOptions(assignees=["editor"], ttl_ms=DAY)

        h.policy.assign = assign
        consulted: list[str] = []

        def can_answer(actor: str, _record: ApprovalRecord, _answer: ApprovalAnswer) -> bool:
            consulted.append(actor)
            return True

        h.policy.can_answer = can_answer

        h.next(call_turn(("ask", ASK), ("publish", {"text": "draft"})))
        request = raw_request("/agents/writer/runs", new_run_body("r1"), "alice")
        interrupted = await frames_of(await h.app(request, AbortController().signal))
        self.assertEqual(len(interrupted.interrupts), 2)
        self.assertEqual(len(assigned), 1)
        events, seen_request, actor = assigned[0]
        self.assertEqual(actor, "alice")
        self.assertIs(seen_request, request)
        self.assertEqual(
            sorted(
                (
                    str(event_to_json(event)["type"]),
                    str(event.request.call and event.request.call.name),
                )
                for event in events
            ),
            [("interrupt", "ask"), ("interrupt", "publish")],
        )
        records = h.records()
        self.assertEqual(
            sorted((str(record.tool_name), list(record.assignees)) for record in records),
            [("ask", ["alice"]), ("publish", ["editor"])],
        )

        ids = _by_tool(records)
        answers = [
            resolved(ids["ask"], {"action": "accept", "content": CONTENT}),
            resolved(ids["publish"]),
        ]
        bob = await h.resume(answers, actor="bob")
        self.assertEqual(bob.status, 403)
        self.assertEqual(consulted, [])
        self.assertEqual([record.status for record in h.records()], ["pending", "pending"])
        self.assertEqual(h.claimed(), [False])
        self.assertEqual(h.log.started, [])

        h.next(call_turn(("answer", ANSWER)))
        alice = await frames_of(await h.resume(answers, actor="alice"))
        assert_matches(alice.finished, {"outcome": {"type": "success"}})
        self.assertEqual(consulted, ["alice", "alice"])
        self.assertEqual(sorted(h.log.started), ["ask", "publish"])

        second = Harness(ask=True)
        second.policy.actor = lambda _request: response_of(401, "")
        second_assigned: list[Sequence[Interrupted]] = []

        def assign_second(events: Sequence[Interrupted], _ctx: AguiAssignContext) -> RecordOptions:
            second_assigned.append(events)
            return RecordOptions(assignees=["editor"], ttl_ms=DAY)

        second.policy.assign = assign_second
        second.next(call_turn(("ask", ASK)))
        frames = (await second.new_run("r2")).frames
        assert_matches(frames[-1], {"type": "RUN_ERROR", "code": "interrupt_not_recorded"})
        self.assertEqual(second.store.to_json(), {"records": [], "runs": []})
        self.assertEqual(second_assigned, [])

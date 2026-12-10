# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""A run the reference interrupted through its router, resumed by Python's (FR-PRO17).

`conformance/fixtures/ag-ui/runs/approval/` (ADR 0024, section 7): the reference's Elysia plugin
served `writer`, whose `publish` call was interrupted for approval; `approvals.json` is the
approval store after the interrupt. Python loads it into a fresh store, serves the same router as
`setup.json` describes, and sends `request.json`: the response, the store after it and the tool's
run must equal `expected.json`. `refused.json` is the same resume sent by an actor `can_answer`
refuses: the reference's status and body, the store unchanged, nothing run.
"""

import json
from collections.abc import Mapping, Sequence

from lugos.ag_ui import AguiApprovals, AguiAssignContext, AguiStart, AguiStartContext, agui_router
from lugos.core import (
    AbortController,
    ApprovalAnswer,
    ApprovalRecord,
    Budget,
    Interrupted,
    JsonValue,
    define_agent,
    stream_part_from_json,
)
from lugos.hitl import MemoryApprovalStore, RecordOptions, create_approvals
from lugos.testing import OfflineAsyncTestCase, canonical, fake_model, fixed_clock, sequential_ids

from ..support.client import content_type, read_text
from ..support.fixtures import FIXTURES, as_list, as_object, read_json
from ..support.router import (
    DAY,
    FUTURE,
    Ctx,
    Log,
    MovableClock,
    approval_tool,
    header_actor,
)
from .test_router_fixtures import comparable, request_of

CASE = FIXTURES / "runs" / "approval"


def _ran(log: Log) -> list[JsonValue]:
    return [
        {"aborted": ran.aborted, "input": ran.input, "marker": ran.marker, "name": ran.name}
        for ran in log.ran
    ]


async def _resume(request: Mapping[str, JsonValue]) -> tuple[JsonValue, JsonValue, JsonValue]:
    """Serve `request` on a router over the stored approvals.

    Return the response, the store after it and what the tool ran, in their fixture forms.
    """
    setup = read_json(CASE / "setup.json")
    store = MemoryApprovalStore.from_json(json.loads((CASE / "approvals.json").read_text("utf-8")))
    log = Log()
    script = [
        [stream_part_from_json(part) for part in as_list(turn)] for turn in as_list(setup["script"])
    ]
    writer = define_agent(
        name="writer",
        model=fake_model([]),
        tools=[approval_tool("publish", log)],
        budget=Budget(max_steps=6),
        clock=fixed_clock(0),
        ids=sequential_ids("writer-"),
    )

    def can_answer(actor: str, _record: ApprovalRecord, _answer: ApprovalAnswer) -> bool:
        return actor == "editor"

    def assign(_events: Sequence[Interrupted], _ctx: AguiAssignContext) -> RecordOptions:
        return RecordOptions(assignees=["editor"], ttl_ms=DAY)

    def start(ctx: AguiStartContext) -> AguiStart:
        marker = "resumed" if ctx.resuming else "run"
        return AguiStart(input="Publish.", context=Ctx(marker), model=fake_model(script))

    desk = create_approvals(store=store, clock=MovableClock(FUTURE))
    router = agui_router(
        agents={"writer": writer},
        start=start,
        approvals=AguiApprovals(
            desk=desk, actor=header_actor, can_answer=can_answer, assign=assign
        ),
    )
    response = await router(request_of(request), AbortController().signal)
    text = await read_text(response)
    kind = content_type(response)
    answered: JsonValue = [response.status, kind, comparable(kind, text)]
    return answered, canonical(store.to_json()), _ran(log)


def _expected(response: Mapping[str, JsonValue]) -> JsonValue:
    kind = response["contentType"]
    body = response["body"]
    assert isinstance(body, str)
    return [response["status"], kind, comparable(kind if isinstance(kind, str) else None, body)]


class ResumeTest(OfflineAsyncTestCase):
    """Python resumes the run the reference's router interrupted."""

    async def test_resume(self) -> None:
        """FR-PRO17: given the AG-UI approval the reference's router recorded and its resuming
        request, when Python's router resumes it, then the response's frames, the approval store
        after it and the tool's run equal the reference's
        """
        expected = read_json(CASE / "expected.json")
        got = await _resume(read_json(CASE / "request.json"))
        self.assertEqual(
            got,
            (
                _expected(as_object(expected["response"])),
                canonical(expected["approvals"]),
                expected["ran"],
            ),
        )

    async def test_refused(self) -> None:
        """FR-PRO17: given the same records and a resume by an actor can_answer refuses, when
        Python's router serves it, then it gets the reference's status and body, the store is
        unchanged and nothing runs
        """
        refused = read_json(CASE / "refused.json")
        got = await _resume(as_object(refused["request"]))
        self.assertEqual(
            got,
            (_expected(as_object(refused["response"])), canonical(refused["approvals"]), []),
        )

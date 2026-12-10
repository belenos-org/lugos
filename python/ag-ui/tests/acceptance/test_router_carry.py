# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/elysia/test/acceptance/carry.test.ts
"""A returned ask's `carry` is server state (ADR 0010, section 4): FR-MI5.

Every body the router sends, its AG-UI frames, its queue and its resumes, is read as text and
searched for a canary that only the carry holds, while the stored run state and the re-run tool
show it is there. Where the reference drives the official client, the test posts the raw request
that client sends.
"""

import json
from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Never

from lugos.ag_ui import Serve
from lugos.core import (
    UNSET,
    AbortController,
    AbortSignal,
    Absent,
    ApprovalAnswer,
    ApprovalRecord,
    Elicitation,
    HttpRequest,
    HttpResponse,
    JsonValue,
    Tool,
    ToolContext,
    ToolElicitation,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.client import read_text
from ..support.router import (
    CONTENT,
    FORM,
    Harness,
    assert_matches,
    call_turn,
    frames_of,
    get_request,
    new_run_body,
    raw_request,
    resolved,
    resume_body,
    text_turn,
)

CANARY = "canary-3f9c1e7a-carry-must-stay-on-the-server"
"""A string that only the carry of each ask holds."""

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

EXPIRES_AT = "2200-01-02T00:00:00.000Z"
"""`new Date(FUTURE + DAY).toISOString()`: the harness clock plus the assigned day."""


@dataclass(frozen=True, slots=True, kw_only=True)
class Seen:
    """What an asking tool saw when it ran again: its answer and its carry."""

    name: str
    answer: JsonValue | Absent
    carry: JsonValue | Absent


def _asking_tool(name: str, seen: list[Seen]) -> Tool[Never]:
    """Return an `external` tool that asks with `FORM` and a carry holding `CANARY`.

    Run again with the answer, it records what it got and returns a value free of the canary.
    """

    def execute(_input: JsonValue, ctx: ToolContext) -> object:
        if ctx.answer is UNSET:
            carry: JsonValue = {"requestState": CANARY, "round": 1}
            form = Elicitation(message=f"Which book for {name}?", requested_schema=FORM)
            return ToolElicitation(elicitation=form, carry=carry)
        seen.append(Seen(name=name, answer=ctx.answer, carry=ctx.carry))
        return {"done": name}

    made: Tool[JsonValue] = Tool(
        name=name,
        description=f"Asks the user, then runs {name}.",
        input_schema={"type": "object"},
        effect="external",
        execute=execute,
    )
    return made


def _interrupt_of(name: str, request_id: str) -> JsonValue:
    """Return the elicitation interrupt of ADR 0007 for the ask of `name`, as `request_id`."""
    return {
        "id": request_id,
        "reason": "elicitation",
        "message": f"Which book for {name}?",
        "toolCallId": f"call-{name}",
        "responseSchema": RESPONSE_SCHEMA,
        "expiresAt": EXPIRES_AT,
        "metadata": {"lugos": {"effect": "external", "requestedSchema": FORM}},
    }


def _yes(_actor: str, _record: ApprovalRecord, _answer: ApprovalAnswer) -> bool:
    return True


class CarryTest(OfflineAsyncTestCase):
    """FR-MI5: a carry never leaves the server."""

    async def test_fr_mi5(self) -> None:
        """FR-MI5: given @lugos/ag-ui and @lugos/elysia served with a run interrupted by returned
        asks whose carry holds a canary string, when the official client runs it and the Elysia
        plugin lists the requests (GET /approvals) and answers them through a partial then a
        final resume, then no AG-UI frame and no Elysia response body contains the canary, while
        the stored run state holds it and the re-run tools receive it as ctx.carry; and each
        interrupt is the elicitation interrupt of ADR 0007
        """
        seen: list[Seen] = []
        h = Harness(tools=[], extra=[_asking_tool("lookup", seen), _asking_tool("confirm", seen)])
        h.policy.can_answer = _yes
        bodies: list[str] = []

        async def tapped(request: HttpRequest, signal: AbortSignal) -> HttpResponse:
            response = await h.app(request, signal)
            text = await read_text(response)
            bodies.append(text)

            async def body() -> AsyncIterator[bytes]:
                yield text.encode()

            return HttpResponse(status=response.status, headers=response.headers, body=body())

        app: Serve = tapped

        async def queue() -> list[JsonValue]:
            response = await app(get_request("/approvals", "author"), AbortController().signal)
            self.assertEqual(response.status, 200)
            listed: JsonValue = json.loads(await read_text(response))
            return listed if isinstance(listed, list) else []

        async def resume(run_id: str, entries: list[JsonValue]) -> HttpResponse:
            request = raw_request("/agents/writer/runs", resume_body(run_id, entries), "author")
            return await app(request, AbortController().signal)

        accept: JsonValue = {"action": "accept", "content": CONTENT}

        h.next(call_turn(("lookup", {}), ("confirm", {})))
        request = raw_request("/agents/writer/runs", new_run_body("r1"), "author")
        first = await frames_of(await app(request, AbortController().signal))
        self.assertIn(CANARY, json.dumps(h.store.to_json()))
        ids = {record.tool_name: record.request_id for record in h.records()}
        self.assertEqual(first.frames[-1]["type"], "RUN_FINISHED")
        self.assertEqual(
            first.frames[-1]["outcome"],
            {
                "type": "interrupt",
                "interrupts": [
                    _interrupt_of("lookup", ids["lookup"]),
                    _interrupt_of("confirm", ids["confirm"]),
                ],
            },
        )

        listed = await queue()
        self.assertEqual(
            [
                (record.get("toolName"), record.get("elicitation"))
                for record in listed
                if isinstance(record, dict)
            ],
            [
                ("lookup", {"message": "Which book for lookup?", "requestedSchema": FORM}),
                ("confirm", {"message": "Which book for confirm?", "requestedSchema": FORM}),
            ],
        )

        partial = await frames_of(await resume("r2", [resolved(ids["lookup"], accept)]))
        self.assertEqual(
            (partial.finished or {}).get("outcome"),
            {"type": "interrupt", "interrupts": [_interrupt_of("confirm", ids["confirm"])]},
        )
        self.assertEqual(
            [record.get("toolName") for record in await queue() if isinstance(record, dict)],
            ["confirm"],
        )

        h.next(text_turn("Done."))
        final = await frames_of(await resume("r3", [resolved(ids["confirm"], accept)]))
        assert_matches(final.finished, {"outcome": {"type": "success"}})
        self.assertEqual(
            seen,
            [
                Seen(name=name, answer=CONTENT, carry={"requestState": CANARY, "round": 1})
                for name in ("lookup", "confirm")
            ],
        )
        self.assertEqual(await queue(), [])

        self.assertEqual(len(bodies), 6)
        self.assertEqual([body for body in bodies if CANARY in body], [])

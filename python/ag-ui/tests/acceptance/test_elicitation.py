# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/ag-ui/test/acceptance/elicitation.test.ts
"""The elicitation interrupt (ADR 0007, section 4): FR-ASK5.

Through the package's entry point and the support client. The interrupt expires in 2200, as in
the reference, whose client compares with real time.
"""

import json
from collections.abc import Sequence

from lugos.ag_ui import (
    AguiRequestContext,
    AguiStart,
    AguiStartContext,
    RecordedInterrupts,
    agui_handler,
)
from lugos.core import AbortController, Elicitation, Interrupted, JsonValue
from lugos.testing import OfflineAsyncTestCase

from ..support.client import parse_frames, read_text, run_body, run_request, verify
from ..support.runs import ask, reply, scripted

EXPIRES_AT = "2200-01-02T00:00:00.000Z"

REQUESTED_SCHEMA: dict[str, JsonValue] = {
    "type": "object",
    "properties": {
        "email": {"type": "string", "format": "email", "title": "Email"},
        "topic": {"type": "string", "enum": ["billing", "access"]},
        "urgent": {"type": "boolean", "default": False},
    },
    "required": ["email", "topic"],
}
MESSAGE = "Which address should we reply to?"
INPUT: dict[str, JsonValue] = {"message": MESSAGE, "requestedSchema": REQUESTED_SCHEMA}


def _start(_ctx: AguiStartContext) -> AguiStart:
    return AguiStart(input="Question")


class ElicitationTest(OfflineAsyncTestCase):
    """FR-ASK5: an ask call ends the stream with an elicitation interrupt."""

    async def test_elicitation_interrupt(self) -> None:
        """FR-ASK5: given an agent whose ask call interrupts, served with an interrupts hook that
        records its arguments and gives an expiresAt, when the client runs it, then the hook
        receives the interrupt events and the request context (request, body) of that AG-UI run;
        RUN_FINISHED has outcome interrupt with one interrupt { id, reason: 'elicitation',
        message, toolCallId, responseSchema, expiresAt }: id is the requestId; message equals
        the input's message; responseSchema is the oneOf of ADR 0007, section 4, whose accept
        branch's content equals the input's requestedSchema; metadata.lugos.requestedSchema
        equals it too; each event passes the schema; the client completes the stream
        """
        agent = scripted([reply([], [("call-ask", "ask", json.dumps(INPUT))])], tools=[ask()]).agent
        seen: list[tuple[Sequence[Interrupted], AguiRequestContext]] = []

        def interrupts(
            events: Sequence[Interrupted], ctx: AguiRequestContext
        ) -> RecordedInterrupts:
            seen.append((events, ctx))
            return {event.request.request_id: EXPIRES_AT for event in events}

        handler = agui_handler(agent=agent, start=_start, interrupts=interrupts)

        request = run_request(run_body("t1", "r1"))
        response = await handler(request, AbortController().signal)
        frames = parse_frames(await read_text(response))
        # The client completes the stream; the interop stage validates Python's streams against
        # `conformance/ag-ui/schema.json` (FR-PRO8).
        verify(frames)

        self.assertEqual(len(seen), 1)
        events, ctx = seen[0]
        self.assertEqual(
            [event.request.elicitation for event in events],
            [Elicitation(message=MESSAGE, requested_schema=REQUESTED_SCHEMA)],
        )
        self.assertIs(ctx.request, request)
        self.assertEqual((ctx.body.thread_id, ctx.body.run_id), ("t1", "r1"))
        self.assertEqual(
            [(message.role, message.fields.get("content")) for message in ctx.body.messages],
            [("user", "Hello")],
        )

        request_id = events[0].request.request_id
        interrupt: dict[str, JsonValue] = {
            "id": request_id,
            "reason": "elicitation",
            "message": MESSAGE,
            "toolCallId": "call-ask",
            "responseSchema": {
                "oneOf": [
                    {
                        "type": "object",
                        "properties": {
                            "action": {"const": "accept"},
                            "content": REQUESTED_SCHEMA,
                        },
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
            },
            "expiresAt": EXPIRES_AT,
            "metadata": {"lugos": {"effect": "read", "requestedSchema": REQUESTED_SCHEMA}},
        }
        last = frames[-1]
        self.assertEqual(
            (last["type"], last.get("metadata")),
            ("RUN_FINISHED", {"lugos": {"stopReason": "interrupted"}}),
        )
        self.assertEqual(last.get("outcome"), {"type": "interrupt", "interrupts": [interrupt]})

# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/hitl/test/acceptance/ask.test.ts
"""The `ask` tool against MCP's form schema (ADR 0007, section 4): FR-ASK3, through agent runs.

FR-ASK4 is carried by tests/usage/test_ask_the_user_a_question.py.
"""

import json
from collections.abc import Sequence

from lugos.core import (
    AgentEvent,
    Budget,
    Elicitation,
    FinishPart,
    FinishReason,
    JsonValue,
    ModelStreamPart,
    ReportedUsage,
    ToolCall,
    ToolResult,
    ToolResultReported,
    define_agent,
)
from lugos.hitl import ask_tool
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock, sequential_ids

from ..support.runs import collect, interrupts, stop_reason_of, text_turn


def call_turn(calls: Sequence[tuple[str, JsonValue]]) -> list[ModelStreamPart]:
    """Return a reply that calls the named tools with the given inputs, in order."""
    parts: list[ModelStreamPart] = [
        ToolCall(call_id=f"call-{name}-{index + 1}", name=name, input=json.dumps(given))
        for index, (name, given) in enumerate(calls)
    ]
    usage = ReportedUsage(input_tokens=10, output_tokens=5)
    return [*parts, FinishPart(finish_reason=FinishReason(unified="tool-calls"), usage=usage)]


def tool_results(events: Sequence[AgentEvent]) -> list[ToolResult]:
    """Return the results of the run's tool calls."""
    return [event.result for event in events if isinstance(event, ToolResultReported)]


PRIMITIVES: dict[str, JsonValue] = {
    "email": {"type": "string", "format": "email"},
    "uri": {"type": "string", "format": "uri"},
    "date": {"type": "string", "format": "date"},
    "dateTime": {
        "type": "string",
        "format": "date-time",
        "title": "When",
        "description": "A time.",
    },
    "text": {"type": "string", "minLength": 1, "maxLength": 40, "default": "Ana"},
    "number": {"type": "number", "minimum": 0, "maximum": 10.5, "default": 1.5},
    "integer": {"type": "integer", "minimum": 1, "maximum": 5},
    "boolean": {"type": "boolean", "default": True},
    "untitledSingle": {"type": "string", "enum": ["red", "green"], "default": "red"},
    "titledSingle": {
        "type": "string",
        "oneOf": [{"const": "r", "title": "Red"}, {"const": "g", "title": "Green"}],
    },
    "untitledMulti": {
        "type": "array",
        "minItems": 1,
        "maxItems": 2,
        "items": {"type": "string", "enum": ["a", "b", "c"]},
        "default": ["a"],
    },
    "titledMulti": {"type": "array", "items": {"anyOf": [{"const": "a", "title": "A"}]}},
    "legacy": {"type": "string", "enum": ["x", "y"], "enumNames": ["Ex", "Why"]},
}
"""One property of each MCP primitive and enum schema kind, as MCP 2026-07-28 spells them."""


def form(properties: dict[str, JsonValue], required: Sequence[str] = ()) -> dict[str, JsonValue]:
    """Return a form schema."""
    return {"type": "object", "properties": properties, "required": list(required)}


VALID = [
    Elicitation(message=f"Give {key}.", requested_schema=form({key: schema}, [key]))
    for key, schema in PRIMITIVES.items()
]

NAME = form({"name": {"type": "string"}})
INVALID: list[JsonValue] = [
    {
        "message": "Nested.",
        "requestedSchema": form(
            {"address": {"type": "object", "properties": {"city": {"type": "string"}}}}
        ),
    },
    {
        "message": "Objects.",
        "requestedSchema": form(
            {
                "people": {
                    "type": "array",
                    "items": {"type": "object", "properties": {"n": {"type": "string"}}},
                }
            }
        ),
    },
    {"message": "Ref.", "requestedSchema": form({"name": {"$ref": "#/$defs/name"}})},
    {"message": "Pattern.", "requestedSchema": form({"name": {"type": "string", "pattern": "^a"}})},
    {"message": "Format.", "requestedSchema": form({"ip": {"type": "string", "format": "ipv4"}})},
    {"mode": "url", "message": "Url.", "requestedSchema": NAME},
    {"message": "Pre-filled.", "requestedSchema": NAME, "content": {"name": "Ana"}},
]


class AskToolTest(OfflineAsyncTestCase):
    """askTool."""

    async def test_ask_tool_against_mcp_forms(self) -> None:
        """FR-ASK3: given askTool() in an agent, scripted ask calls whose requestedSchema uses each
        MCP primitive (string with each format, number, integer, boolean, untitled and titled
        single-select, untitled and titled multi-select, legacy enumNames), and calls with a nested
        object property, an array of objects, a $ref, an unknown keyword, a format outside MCP's
        list, mode: 'url', or an extra input key such as content, when they run, then each valid
        call interrupts, with elicitation { message, requestedSchema } equal to the input, and each
        invalid call gets an input_invalid result, the run continues, and nothing interrupts
        """
        inputs: list[tuple[str, JsonValue]] = [
            ("ask", {"message": ask.message, "requestedSchema": ask.requested_schema})
            for ask in VALID
        ]
        asking = define_agent(
            name="assistant",
            model=fake_model([call_turn(inputs), text_turn("Not asked.")]),
            tools=[ask_tool()],
            budget=Budget(max_steps=6),
            clock=fixed_clock(0),
            ids=sequential_ids("a-"),
        )
        asked = await collect(asking.run("Ask me."))
        self.assertEqual(stop_reason_of(asked), "interrupted")
        self.assertEqual([event.request.elicitation for event in interrupts(asked)], VALID)
        for event in interrupts(asked):
            self.assertEqual(event.request.effect, "read")
            self.assertEqual(None if event.request.call is None else event.request.call.name, "ask")

        model = fake_model(
            [call_turn([("ask", given) for given in INVALID]), text_turn("I will not ask.")]
        )
        refusing = define_agent(
            name="assistant",
            model=model,
            tools=[ask_tool()],
            budget=Budget(max_steps=6),
            clock=fixed_clock(0),
            ids=sequential_ids("b-"),
        )
        refused = await collect(refusing.run("Ask me."))
        self.assertEqual(interrupts(refused), [])
        self.assertEqual(stop_reason_of(refused), "end")
        results = tool_results(refused)
        self.assertEqual(len(results), len(INVALID))
        for result in results:
            self.assertEqual(result.kind, "error")
            assert isinstance(result.output, dict)
            self.assertEqual(result.output.get("code"), "input_invalid")
        self.assertEqual(len(model.requests), 2)

# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/tools/test/usage/define-a-tool-from-a-schema.test.ts
"""Define a tool from a schema.

Task: define a tool from a schema, so the model sees its JSON Schema and only valid input runs.
This file shows what the model receives and what reaches `execute`. A Python input schema is the
JSON Schema the model sees and the validator that gives `execute` its value.
"""

from collections.abc import Sequence
from typing import TypedDict

from lugos.core import (
    Budget,
    FinishPart,
    FinishReason,
    Invalid,
    Issue,
    JsonSchema,
    JsonValue,
    ModelStreamPart,
    TextDeltaPart,
    ToolCall,
    ToolContext,
    ToolResult,
    ToolResultReported,
    ToolSpec,
    Valid,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model
from lugos.tools import ToolInputSchema, define_tool


class Trip(TypedDict):
    """The validated input of `plan_trip`."""

    city: str
    days: int


# `days` has a default: the model may omit it, and `execute` receives 1.
TRIP_SCHEMA: JsonSchema = {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "type": "object",
    "properties": {"city": {"type": "string"}, "days": {"type": "integer", "default": 1}},
    "required": ["city"],
}


def validate_trip(value: JsonValue) -> Valid[Trip] | Invalid:
    """Check a trip and fill the default of `days`."""
    if isinstance(value, dict):
        city, days = value.get("city"), value.get("days", 1)
        if isinstance(city, str) and isinstance(days, int) and not isinstance(days, bool):
            trip: Trip = {"city": city, "days": days}
            return Valid(value=trip)
    return Invalid(issues=(Issue(message="city must be a string"),))


TRIP_INPUT = ToolInputSchema(schema=TRIP_SCHEMA, validate=validate_trip)


def scripted(input: str) -> Sequence[Sequence[ModelStreamPart]]:
    """Return a script of one tool call with `input`, then an answer."""
    return [
        [
            ToolCall(call_id="call-1", name="plan_trip", input=input),
            FinishPart(finish_reason=FinishReason(unified="tool-calls")),
        ],
        [
            TextDeltaPart(delta="Here is your plan."),
            FinishPart(finish_reason=FinishReason(unified="stop")),
        ],
    ]


class DefineAToolFromASchemaTest(OfflineAsyncTestCase):
    """Define a tool from a schema."""

    async def test_valid_input(self) -> None:
        """FR-TL1: given a tool defined from a zod schema with a defaulted field, when an agent runs
        it with valid input, then the model sees its name, its description and the draft 2020-12
        input form where the default is optional, and execute receives the default
        """
        received: list[Trip] = []

        def execute(trip: Trip, _ctx: ToolContext) -> str:
            received.append(trip)
            return f"{trip['days']} day(s) in {trip['city']}"

        plan_trip = define_tool(
            name="plan_trip",
            description="Plan a trip to a city.",
            input=TRIP_INPUT,
            effect="read",
            execute=execute,
        )
        model = fake_model(scripted('{"city":"Lyon"}'))
        agent = define_agent(
            name="planner", model=model, tools=[plan_trip], budget=Budget(max_steps=3)
        )

        result = await agent.run("Plan a trip to Lyon.").result

        # The model receives the tool as written: its name, its description and its JSON Schema.
        self.assertEqual(
            model.requests[0].tools,
            (
                ToolSpec(
                    name="plan_trip",
                    description="Plan a trip to a city.",
                    input_schema=plan_trip.input_schema,
                ),
            ),
        )
        self.assertEqual(plan_trip.input_schema, TRIP_SCHEMA)
        # `days` has a default, so the model may leave it out.
        self.assertEqual(plan_trip.input_schema.get("required"), ["city"])
        self.assertEqual(received, [{"city": "Lyon", "days": 1}])
        self.assertEqual(result.output, "Here is your plan.")

    async def test_wrong_shape(self) -> None:
        """FR-TL1: given a tool defined from a schema, when the model sends input of the wrong
        shape, then the tool call returns an input_invalid error result to the model and execute
        never runs
        """
        received: list[Trip] = []

        def execute(trip: Trip, _ctx: ToolContext) -> str:
            received.append(trip)
            return "planned"

        plan_trip = define_tool(
            name="plan_trip",
            description="Plan a trip to a city.",
            input=TRIP_INPUT,
            effect="read",
            execute=execute,
        )
        agent = define_agent(
            name="planner",
            model=fake_model(scripted('{"city":3}')),
            tools=[plan_trip],
            budget=Budget(max_steps=3),
        )

        run = agent.run("Plan a trip.")
        results: list[ToolResult] = []
        async for event in run:
            if isinstance(event, ToolResultReported):
                results.append(event.result)

        self.assertEqual(
            [(each.kind, code_of(each.output)) for each in results], [("error", "input_invalid")]
        )
        self.assertEqual(received, [])
        # The model reads the error and goes on.
        self.assertEqual((await run.result).stop_reason, "end")


def code_of(output: JsonValue) -> JsonValue:
    """Return the `code` of a tool error's output."""
    return output.get("code") if isinstance(output, dict) else None

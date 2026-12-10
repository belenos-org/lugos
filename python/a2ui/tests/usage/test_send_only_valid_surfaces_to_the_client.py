# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/a2ui/test/usage/send-only-valid-surfaces-to-the-client.test.ts
"""Task: turn the surfaces of tool results into AG-UI activities; only valid ones reach the client.

The README maps the events of a run:
https://github.com/belenos-org/lugos/tree/main/python/a2ui/README.md#example
"""

import json

from lugos.a2ui import A2uiActivity, a2ui_activity, a2ui_payload, read_catalog
from lugos.core import (
    AgentEvent,
    Budget,
    FinishPart,
    FinishReason,
    JsonValue,
    ModelStreamPart,
    TextDelta,
    TextDeltaPart,
    ToolCall,
    ToolResult,
    ToolResultKind,
    ToolResultReported,
    Valid,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model
from lugos.tools import ToolInputSchema, define_tool

CATALOG = read_catalog(
    document={
        "catalogId": "example.com:hours",
        "components": {
            "Card": {
                "allowedParents": ["Surface"],
                "allowedChildren": ["Text"],
                "properties": {
                    "component": {"const": "Card"},
                    "children": {"$ref": "common_types.json#/$defs/ChildList"},
                },
                "required": ["component", "children"],
            },
            "Text": {
                "allowedParents": ["Card"],
                "properties": {
                    "component": {"const": "Text"},
                    "text": {"type": "string"},
                    "tone": {"enum": ["info", "warn"]},
                },
                "required": ["component", "text"],
            },
        },
    }
)


def operations(components: list[JsonValue]) -> list[JsonValue]:
    """Return the a2ui_operations list of one surface."""
    create: JsonValue = {
        "surfaceId": "hours",
        "catalogId": "example.com:hours",
        "components": components,
    }
    return [{"version": "1.0", "createSurface": create}]


class SendOnlyValidSurfacesToTheClientTest(OfflineAsyncTestCase):
    """Send only valid surfaces to the client."""

    def test_activities(self) -> None:
        """FR-UI5: given a2uiActivity(catalog), when it receives a tool.result value with a valid
        payload, one with an invalid payload, an error result and a text.delta, then the first
        returns { messageId: 'a2ui-surface-<callId>', activityType: 'a2ui-surface', content: {
        a2ui_operations }, replace: true } and the others return undefined
        """
        valid = operations(
            [
                {"id": "root", "component": "Card", "children": ["hours"]},
                {"id": "hours", "component": "Text", "text": "Open from 8:00."},
            ]
        )
        # Its only error is UNALLOWED_PARENT: a Text where the design wants a Card.
        invalid = operations([{"id": "root", "component": "Text", "text": "Open from 8:00."}])

        def tool_result(kind: ToolResultKind, a2ui_operations: list[JsonValue]) -> AgentEvent:
            output: JsonValue = {"a2ui_operations": a2ui_operations}
            result = ToolResult(call_id="call-7", name="show_hours", kind=kind, output=output)
            return ToolResultReported(result=result)

        # Give this function as the `activities` option of an AG-UI handler, or map a run's events.
        activities = a2ui_activity(catalog=CATALOG)

        activity = activities(tool_result("value", valid))
        self.assertEqual(
            activity,
            A2uiActivity(message_id="a2ui-surface-call-7", content={"a2ui_operations": valid}),
        )
        assert activity is not None
        self.assertEqual((activity.activity_type, activity.replace), ("a2ui-surface", True))
        self.assertIsNone(activities(tool_result("value", invalid)))
        script = operations([{"id": "root", "component": "Script", "code": "alert(1)"}])
        self.assertIsNone(activities(tool_result("value", script)))
        self.assertIsNone(activities(tool_result("error", valid)))
        self.assertIsNone(activities(TextDelta(message_id="m1", delta="Hello")))

    async def test_run(self) -> None:
        """given a run whose model first fills a block the catalogue refuses, then a valid one,
        when each event of the run goes through a2uiActivity, then only the valid tool result
        becomes an activity
        """

        # The model fills a block; the tool's pure render builds the surface.
        def block(value: JsonValue) -> Valid[JsonValue]:
            return Valid(value=value)

        def render(value: JsonValue) -> JsonValue:
            fields = value if isinstance(value, dict) else {}
            text: JsonValue = {
                "id": "hours",
                "component": "Text",
                "tone": fields.get("tone"),
                "text": "Hi",
            }
            card: JsonValue = {"id": "root", "component": "Card", "children": ["hours"]}
            return {"a2ui_operations": operations([card, text])}

        show_hours = define_tool(
            name="show_hours",
            description="Shows the opening hours. tone is info or warn.",
            input=ToolInputSchema(schema={"type": "object"}, validate=block),
            output=a2ui_payload(catalog=CATALOG),
            effect="read",
            execute=lambda value, _ctx: render(value),
        )

        def show_step(call_id: str, tone: str) -> list[ModelStreamPart]:
            return [
                ToolCall(call_id=call_id, name="show_hours", input=json.dumps({"tone": tone})),
                FinishPart(finish_reason=FinishReason(unified="tool-calls")),
            ]

        done: list[ModelStreamPart] = [
            TextDeltaPart(delta="Shown."),
            FinishPart(finish_reason=FinishReason(unified="stop")),
        ]
        agent = define_agent(
            name="reader",
            model=fake_model([show_step("call-1", "loud"), show_step("call-2", "info"), done]),
            tools=[show_hours],
            budget=Budget(max_steps=4),
        )

        activities = a2ui_activity(catalog=CATALOG)
        sent: list[A2uiActivity] = []
        async for event in agent.run("When does the harbour open?"):
            activity = activities(event)
            if activity is not None:
                sent.append(activity)
        self.assertEqual([activity.message_id for activity in sent], ["a2ui-surface-call-2"])

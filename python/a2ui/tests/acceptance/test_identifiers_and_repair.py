# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""FR-PRO6: A2UI identifiers, and an invalid surface the model repairs before it is shown.

The identifier cases are the reference's, from `conformance/fixtures/a2ui/identifiers.json`. One
is a code point assigned in Unicode 17: Python checks identifiers with the tables of its own
`unicodedata`, so where that code point is still unassigned (`Cn`) it is refused (divergence D-48).
"""

import json
import unicodedata

from lugos.a2ui import A2uiActivity, a2ui_activity, a2ui_payload, check_messages, read_catalog
from lugos.core import (
    Budget,
    FinishPart,
    FinishReason,
    JsonValue,
    ModelStreamPart,
    TextDeltaPart,
    ToolCall,
    ToolResultReported,
    Valid,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model, sequential_ids
from lugos.tools import ToolInputSchema, define_tool

from ..support.fixtures import FIXTURES, as_list, as_object, errors_json, read_json

IDENTIFIERS = read_json(FIXTURES / "identifiers.json")
CATALOG = read_catalog(document=read_json(FIXTURES / "payloads.json")["catalog"])


def render(block: JsonValue) -> JsonValue:
    """Render the model's block, purely: becomes one surface of a Card and a Text."""
    text = as_object(block)["text"]
    components: list[JsonValue] = [
        {"id": "root", "component": "Card", "children": ["answer"]},
        {"id": "answer", "component": "Text", "text": text},
    ]
    create: JsonValue = {
        "surfaceId": "answer",
        "catalogId": "urn:lugos:test:reader",
        "components": components,
    }
    return {"a2ui_operations": [{"version": "1.0", "createSurface": create}]}


def accept(value: JsonValue) -> Valid[JsonValue]:
    """Accept the model's block as it is."""
    return Valid(value=value)


def show(text: JsonValue, call_id: str) -> list[ModelStreamPart]:
    """Return a model reply that asks to show a block whose text is `text`."""
    return [
        ToolCall(call_id=call_id, name="show_answer", input=json.dumps({"text": text})),
        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
    ]


class IdentifiersAndRepairTest(OfflineAsyncTestCase):
    """Identifiers follow UAX #31; only a valid surface becomes an activity."""

    def test_identifiers(self) -> None:
        """FR-PRO6: given the identifiers root, _a, é1, 1a, a-b, the empty string and a code point
        assigned in Unicode 17, when check_messages checks a surface using each, then the first
        three are accepted, the next three give VALIDATION_FAILED, and the Unicode-17 code point
        gets the reference's verdict, except that it is refused under D-48 when it is Cn in the
        running unicodedata
        """
        cases = list(map(as_object, as_list(IDENTIFIERS["cases"])))
        self.assertEqual(
            [(case["id"], case["accepted"]) for case in cases],
            [
                ("root", True),
                ("_a", True),
                ("é1", True),
                ("1a", False),
                ("a-b", False),
                ("", False),
                ("\U00010940", True),
            ],
        )
        for case in cases:
            errors = check_messages(catalog=CATALOG, payload=case["payload"])
            identifier = str(case["id"])
            if "unicode" in case and unicodedata.category(identifier) == "Cn":
                # D-48: unassigned in this Python's Unicode tables, so not an identifier here.
                self.assertLess(unicodedata.unidata_version, str(case["unicode"]))
                self.assertEqual(
                    [(error.code, error.path) for error in errors],
                    [("VALIDATION_FAILED", "/0/createSurface/components/1/id")],
                )
            else:
                self.assertEqual((identifier, errors_json(errors)), (identifier, case["errors"]))

    async def test_repair(self) -> None:
        """FR-PRO6: given a tool whose output is an invalid surface, when a run uses a2ui_payload
        and a2ui_activity, then the model receives output_invalid, repairs, and only the valid
        surface becomes an activity (None before)
        """
        tool = define_tool(
            name="show_answer",
            description="Shows the answer to the reader.",
            input=ToolInputSchema(schema={"type": "object"}, validate=accept),
            output=a2ui_payload(catalog=CATALOG),
            effect="read",
            execute=lambda block, _ctx: render(block),
        )
        done: list[ModelStreamPart] = [
            TextDeltaPart(delta="Shown."),
            FinishPart(finish_reason=FinishReason(unified="stop")),
        ]
        agent = define_agent(
            name="reader",
            model=fake_model([show(42, "call-1"), show("Opens at 8:00.", "call-2"), done]),
            tools=[tool],
            budget=Budget(max_steps=4),
            ids=sequential_ids(),
        )
        activities = a2ui_activity(catalog=CATALOG)
        seen: list[tuple[JsonValue, A2uiActivity | None]] = []
        run = agent.run("When does the harbour open?")
        async for event in run:
            if isinstance(event, ToolResultReported):
                seen.append((event.result.output, activities(event)))
        self.assertEqual((await run.result).stop_reason, "end")

        (first, before), (second, after) = seen
        error = as_object(first)
        self.assertEqual(error.get("code"), "output_invalid")
        self.assertIn(
            "/a2ui_operations/0/createSurface/components/1/text", str(error.get("message"))
        )
        self.assertIsNone(before)
        valid = render({"text": "Opens at 8:00."})
        self.assertEqual(second, valid)
        self.assertEqual(
            after, A2uiActivity(message_id="a2ui-surface-call-2", content=dict(as_object(valid)))
        )
        self.assertEqual(
            (after.activity_type, after.replace) if after else None, ("a2ui-surface", True)
        )

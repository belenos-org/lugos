# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/a2ui/test/usage/let-the-model-repair-an-invalid-interface.test.ts
"""Task: make an invalid interface go back to the model as output_invalid, so it can repair it.

The model fills the application's blocks and a pure render builds the surface; the model never
writes the component tree. The guide's complete program shows the happy path:
https://github.com/belenos-org/lugos/blob/main/docs/guides/a2ui.md#a-complete-program
"""

import json
from collections.abc import Iterator

from lugos.a2ui import A2uiPayload, a2ui_payload, check_messages, read_catalog
from lugos.core import (
    Budget,
    FinishPart,
    FinishReason,
    Invalid,
    JsonValue,
    ModelStreamPart,
    RunHandle,
    TextDeltaPart,
    ToolCall,
    ToolResult,
    ToolResultReported,
    Valid,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock, sequential_ids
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
                    "text": {"$ref": "common_types.json#/$defs/DynamicString"},
                    "tone": {"enum": ["info", "warn"]},
                },
                "required": ["component", "text"],
            },
        },
    }
)


def payload(*children: JsonValue) -> A2uiPayload:
    """Return the tool output of one surface: a Card holding the given components."""
    components: list[JsonValue] = [{"id": "root", "component": "Card", "children": ["hours"]}]
    create: JsonValue = {
        "surfaceId": "hours",
        "catalogId": "example.com:hours",
        "components": components,
    }
    components.extend(children)
    return {"a2ui_operations": [{"version": "1.0", "createSurface": create}]}


def issues(checked: Valid[A2uiPayload] | Invalid) -> list[str]:
    """Return the messages of a refusal, or nothing for an accepted value."""
    return [issue.message for issue in checked.issues] if isinstance(checked, Invalid) else []


def block(value: JsonValue) -> Valid[JsonValue] | Invalid:
    """Check the block the model fills: a tone and a text, both strings."""
    fields = value if isinstance(value, dict) else {}
    if all(isinstance(fields.get(key), str) for key in ("tone", "text")):
        return Valid(value=value)
    return Invalid(issues=())


BLOCK = ToolInputSchema(
    schema={
        "type": "object",
        "properties": {"tone": {"type": "string"}, "text": {"type": "string"}},
        "required": ["tone", "text"],
    },
    validate=block,
)


def render(value: JsonValue) -> A2uiPayload:
    """Render the model's block into the surface, purely."""
    fields = value if isinstance(value, dict) else {}
    tone, text = fields.get("tone"), fields.get("text")
    return payload({"id": "hours", "component": "Text", "tone": tone, "text": text})


SHOW = define_tool(
    name="show_hours",
    description="Shows the opening hours. tone is info or warn.",
    input=BLOCK,
    output=a2ui_payload(catalog=CATALOG),
    effect="read",
    execute=lambda value, _ctx: render(value),
)
INVALID: JsonValue = {
    "tone": "loud",
    "text": "Open from 8:00.",
}  # 'loud' is no tone of the catalogue
VALID: JsonValue = {"tone": "info", "text": "Open from 8:00."}


def show_step(value: JsonValue, call_id: str) -> list[ModelStreamPart]:
    """Return a model reply that fills a block."""
    return [
        ToolCall(call_id=call_id, name="show_hours", input=json.dumps(value)),
        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
    ]


async def results(run: RunHandle) -> list[ToolResult]:
    """Return the tool results of a run, in order."""
    return [event.result async for event in run if isinstance(event, ToolResultReported)]


class Unreadable(list[object]):
    """A list whose items cannot be read, as the reference's object whose getter throws."""

    def __iter__(self) -> Iterator[object]:
        """Fail."""
        raise RuntimeError("no")


class LetTheModelRepairAnInvalidInterfaceTest(OfflineAsyncTestCase):
    """Let the model repair an invalid interface."""

    async def test_issues(self) -> None:
        """given a surface with two errors, and one whose only error is a Text at the top, when the
        a2uiPayload validator checks them, then it returns one issue per error, each starting with
        the JSON Pointer of its place, and refuses both
        """
        validator = a2ui_payload(catalog=CATALOG)

        valid = payload({"id": "hours", "component": "Text", "text": "Open from 8:00."})
        self.assertEqual(validator(valid), Valid(value=valid))
        # An issue about the whole value names its place too: the root pointer '/'.
        self.assertRegex(issues(validator(None))[0], r"^/: ")

        two_errors = payload({"id": "hours", "component": "Text", "text": 8, "color": "red"})
        self.assertEqual(
            [message.split(":")[0] for message in issues(validator(two_errors))],
            [
                "/a2ui_operations/0/createSurface/components/1/text",
                "/a2ui_operations/0/createSurface/components/1/color",
            ],
        )

        text_at_the_top: A2uiPayload = {
            "a2ui_operations": [
                {
                    "version": "1.0",
                    "createSurface": {
                        "surfaceId": "hours",
                        "catalogId": "example.com:hours",
                        "components": [
                            {"id": "root", "component": "Text", "text": "Open from 8:00."}
                        ],
                    },
                }
            ]
        }
        errors = check_messages(catalog=CATALOG, payload=text_at_the_top["a2ui_operations"])
        self.assertEqual([error.code for error in errors], ["UNALLOWED_PARENT"])
        self.assertEqual(len(issues(validator(text_at_the_top))), 1)

        # a2ui_operations is the list of messages, not one message.
        self.assertEqual(len(issues(validator({"a2ui_operations": {"version": "1.0"}}))), 1)

    async def test_repair(self) -> None:
        """FR-UI3: given odd values, a tool with output a2uiPayload whose model sends invalid
        blocks then valid ones, and one always invalid with maxSteps 3, when they validate and
        run, then nothing throws, the first result is output_invalid naming a path, the next the
        payload, and the last run hits max_steps
        """
        # check_messages and the validator return errors, never raise, whatever the value.
        deep: object = "leaf"
        for level in range(100_000):
            deep = [deep] if level % 2 else {"deep": deep}
        loop: dict[str, object] = {"version": "1.0"}
        loop["self"] = loop
        unreadable = Unreadable(["1.0"])
        hostile: list[object] = [None, 0, float("nan"), "", "createSurface", [], [1, "a"]]
        hostile += [deep, [deep], loop, [loop], [unreadable]]
        self.assertEqual(
            [
                (error.code, error.path, error.message, error.surface_id)
                for error in check_messages(catalog=CATALOG, payload=[unreadable])
            ],
            [("VALIDATION_FAILED", "", "the value cannot be read", None)],
        )
        for data_model in (loop, {"deep": deep}):
            components: JsonValue = [{"id": "root", "component": "Card", "children": []}]
            create: dict[str, object] = {
                "surfaceId": "hours",
                "catalogId": "example.com:hours",
                "components": components,
            }
            hostile.append(
                [{"version": "1.0", "createSurface": {**create, "dataModel": data_model}}]
            )
        validator = a2ui_payload(catalog=CATALOG)
        for value in hostile:
            self.assertGreater(len(check_messages(catalog=CATALOG, payload=value)), 0)
            self.assertGreater(len(issues(validator(value))), 0)
            self.assertGreater(len(issues(validator({"a2ui_operations": value}))), 0)

        # The model fills a block; the tool's pure render turns it into the surface.
        done: list[ModelStreamPart] = [
            TextDeltaPart(delta="Shown."),
            FinishPart(finish_reason=FinishReason(unified="stop")),
        ]
        repaired = define_agent(
            name="reader",
            model=fake_model([show_step(INVALID, "call-1"), show_step(VALID, "call-2"), done]),
            tools=[SHOW],
            budget=Budget(max_steps=4),
            clock=fixed_clock(0),
            ids=sequential_ids(),
        ).run("Show the opening hours.")
        first, second = await results(repaired)
        self.assertEqual((first.call_id, first.kind), ("call-1", "error"))
        output = first.output if isinstance(first.output, dict) else {}
        self.assertEqual(output.get("code"), "output_invalid")
        self.assertIn(
            "/a2ui_operations/0/createSurface/components/1/tone", str(output.get("message"))
        )
        self.assertEqual(
            second,
            ToolResult(call_id="call-2", name="show_hours", kind="value", output=render(VALID)),
        )
        self.assertEqual((await repaired.result).stop_reason, "end")

        stubborn = define_agent(
            name="reader",
            model=fake_model([show_step(INVALID, f"call-{n}") for n in (1, 2, 3)]),
            tools=[SHOW],
            budget=Budget(max_steps=3),
            clock=fixed_clock(0),
            ids=sequential_ids(),
        ).run("Show the opening hours.")
        self.assertEqual([result.kind for result in await results(stubborn)], ["error"] * 3)
        self.assertEqual((await stubborn.result).stop_reason, "max_steps")

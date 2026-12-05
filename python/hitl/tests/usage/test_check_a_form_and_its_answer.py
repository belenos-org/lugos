# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/hitl/test/usage/check-a-form-and-its-answer.test.ts
"""Check a form and its answer.

Task: check a form before showing it, and an answer before sending it, with the same rules the desk
and the `ask` tool apply: MCP's form request (`parse_elicitation`) and MCP's restricted form schema
(`check_elicitation`). A user interface, or a server that relays MCP elicitations, uses them to
refuse early. The rules are listed in the README (python/hitl/README.md, "API surface").
"""

import inspect

from lugos.core import Elicitation, Invalid, JsonSchema, JsonValue, Valid
from lugos.hitl import ask_tool, check_elicitation, parse_elicitation
from lugos.testing import OfflineAsyncTestCase


def form(properties: dict[str, JsonValue], required: list[str] | None = None) -> JsonSchema:
    """Return a form schema."""
    required_list: list[JsonValue] = [*(required or [])]
    return {"type": "object", "properties": properties, "required": required_list}


PROFILE = form(
    {
        "name": {"type": "string", "minLength": 2, "maxLength": 3},
        "age": {"type": "integer", "minimum": 0, "maximum": 130},
        "ratio": {"type": "number", "maximum": 1},
        "ok": {"type": "boolean"},
        "born": {"type": "string", "format": "date"},
        "color": {"type": "string", "oneOf": [{"const": "r", "title": "Red"}]},
        "size": {"type": "string", "enum": ["s", "m"], "enumNames": ["Small", "Medium"]},
        "tags": {
            "type": "array",
            "minItems": 1,
            "maxItems": 2,
            "items": {"type": "string", "enum": ["a", "b"]},
        },
        "topics": {"type": "array", "items": {"anyOf": [{"const": "x", "title": "Ex"}]}},
    },
    ["name"],
)
"""A form with one property of each kind MCP allows."""

BAD_ANSWERS: list[tuple[str, JsonValue]] = [
    ("not an object", ["Ana"]),
    ("a missing required property", {"age": 1}),
    ("an extra property", {"name": "Ana", "city": "Paris"}),
    ("a string too short", {"name": "A"}),
    ("a string too long", {"name": "Anaïs"}),
    ("a number given as a string", {"name": "Ana", "age": "30"}),
    ("a fractional integer", {"name": "Ana", "age": 1.5}),
    ("a number below its minimum", {"name": "Ana", "age": -1}),
    ("a number above its maximum", {"name": "Ana", "ratio": 2}),
    ("a string for a boolean", {"name": "Ana", "ok": "true"}),
    ("a value outside the choices", {"name": "Ana", "color": "g"}),
    ("a duplicate choice", {"name": "Ana", "tags": ["a", "a"]}),
    ("too many choices", {"name": "Ana", "tags": ["a", "b", "a"]}),
    ("too few choices", {"name": "Ana", "tags": []}),
    ("a choice that is not a string", {"name": "Ana", "tags": [1]}),
]

BAD_FORMS: list[tuple[str, JsonValue]] = [
    ("a schema that is not an object form", {"type": "array"}),
    ("properties that are not an object", {"type": "object", "properties": []}),
    ("required naming no property", form({"a": {"type": "boolean"}}, ["b"])),
    ("a property that is not a schema", form({"a": "string"})),
    ("an unknown type", form({"a": {"type": "null"}})),
    ("a non-string title", form({"a": {"type": "boolean", "title": 1}})),
    ("a negative minLength", form({"a": {"type": "string", "minLength": -1}})),
    ("a non-numeric maximum", form({"a": {"type": "number", "maximum": "9"}})),
    ("an empty enum", form({"a": {"type": "string", "enum": []}})),
    (
        "enumNames of another length",
        form({"a": {"type": "string", "enum": ["x"], "enumNames": []}}),
    ),
    ("an untitled option", form({"a": {"type": "string", "oneOf": [{"const": "x"}]}})),
    (
        "items with an extra key",
        form({"a": {"type": "array", "items": {"anyOf": [], "type": "x"}}}),
    ),
    ("items that are not an object", form({"a": {"type": "array", "items": "string"}})),
    ("items without type", form({"a": {"type": "array", "items": {"enum": ["x"]}}})),
    ("a default of the wrong type", form({"a": {"type": "boolean", "default": "yes"}})),
    ("a non-string $schema", {**form({}), "$schema": 1}),
]


class CheckAFormAndItsAnswerTest(OfflineAsyncTestCase):
    """Check a form and its answer."""

    def test_parse_a_form_request(self) -> None:
        """given a form request from a model or an MCP server, when parseElicitation reads it, then
        a valid request gives its message and form, without mode, and anything else gives issues
        """
        request: JsonValue = {
            "mode": "form",
            "message": "Your profile?",
            "requestedSchema": PROFILE,
        }
        parsed = parse_elicitation(request)
        expected = Elicitation(message="Your profile?", requested_schema=PROFILE)
        self.assertEqual(parsed, Valid(value=expected))
        refused: list[JsonValue] = [
            "Your profile?",
            {"requestedSchema": PROFILE},
            {**request, "content": {"name": "Ana"}},
            {**request, "mode": "url"},
            {"message": "Where?", "requestedSchema": form({"city": {"type": "object"}})},
        ]
        for value in refused:
            outcome = parse_elicitation(value)
            self.assertIsInstance(outcome, Invalid, value)
            assert isinstance(outcome, Invalid)
            self.assertGreater(len(outcome.issues), 0, value)

    async def test_the_ask_tool_applies_the_same_rule(self) -> None:
        """given the ask tool, when its input is checked before the tool call runs, then it applies
        the same rule as parseElicitation
        """
        validate = ask_tool().validate
        assert validate is not None
        request: JsonValue = {
            "mode": "form",
            "message": "Your profile?",
            "requestedSchema": PROFILE,
        }
        checked = validate(request)
        checked = await checked if inspect.isawaitable(checked) else checked
        expected = Elicitation(message="Your profile?", requested_schema=PROFILE)
        self.assertEqual(checked, Valid(value=expected))
        refused = validate({"requestedSchema": PROFILE})
        refused = await refused if inspect.isawaitable(refused) else refused
        self.assertIsInstance(refused, Invalid)

    def test_answers_that_fit(self) -> None:
        """given answers that fit the form, when checkElicitation checks them, then it finds no
        issue; string lengths count characters, not UTF-16 units
        """
        self.assertEqual(check_elicitation(PROFILE, {"name": "Ana"}), ())
        self.assertEqual(check_elicitation(PROFILE, {"name": "😀😀"}), ())
        full: JsonValue = {
            "name": "Ana",
            "age": 30,
            "ratio": 0.5,
            "ok": False,
            "born": "1990-04-01",
            "color": "r",
            "size": "m",
            "tags": ["a", "b"],
            "topics": ["x"],
        }
        self.assertEqual(check_elicitation(PROFILE, full), ())

    def test_answers_that_do_not_fit(self) -> None:
        """given an answer with %s, when checkElicitation checks it, then it lists an issue"""
        for name, content in BAD_ANSWERS:
            with self.subTest(name):
                self.assertGreater(len(check_elicitation(PROFILE, content)), 0)

    def test_forms_outside_mcp(self) -> None:
        """given a form with %s, when checkElicitation checks any answer, then it lists an issue, as
        for no MCP form
        """
        for name, bad in BAD_FORMS:
            with self.subTest(name):
                self.assertGreater(len(check_elicitation(bad, {})), 0)

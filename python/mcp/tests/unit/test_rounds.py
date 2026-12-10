# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/mcp/test/unit/rounds.test.ts
"""The pure rounds of an input-required call (ADR 0010, section 4).

A carry that lugos did not write, or an approved answer without content, ends the call as a value.
No public seam produces either, so this internal test guards them; the usage tests show the rounds.
"""

import json

from lugos.core import UNSET, JsonValue, ToolError
from lugos.mcp._domain.rounds import start_of
from lugos.testing import OfflineTestCase

FORM: JsonValue = {"type": "object", "properties": {"ok": {"type": "boolean"}}, "required": ["ok"]}
QUESTION: dict[str, JsonValue] = {"key": "confirm", "message": "Sure?", "requestedSchema": FORM}
CARRY: dict[str, JsonValue] = {"pending": [QUESTION], "collected": {}, "round": 1}


class RoundsTest(OfflineTestCase):
    """rounds."""

    def test_foreign_carry(self) -> None:
        """ends with tool_failed for a carry lugos did not write"""
        broken: list[JsonValue] = [
            "text",
            {**CARRY, "round": "one"},
            {**CARRY, "collected": []},
            {**CARRY, "pending": []},
            {**CARRY, "pending": "confirm"},
            {**CARRY, "pending": [QUESTION, {"key": "other"}]},
            {**CARRY, "pending": [{**QUESTION, "requestedSchema": "form"}]},
            {**CARRY, "pending": [{**QUESTION, "key": 1}]},
            {**CARRY, "requestState": 7},
        ]
        for value in broken:
            with self.subTest(json.dumps(value)):
                step = start_of(value, {"ok": True})
                self.assertIsInstance(step, ToolError)
                assert isinstance(step, ToolError)
                self.assertEqual(step.code, "tool_failed")

    def test_answer_without_content(self) -> None:
        """ends with input_invalid when an approved answer has no content"""
        step = start_of(CARRY, UNSET)
        self.assertIsInstance(step, ToolError)
        assert isinstance(step, ToolError)
        self.assertEqual(step.code, "input_invalid")

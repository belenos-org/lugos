# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/tools/test/usage/cap-the-size-of-a-tool-result.test.ts
"""Cap the size of a tool result.

Task: cap the size of a tool result, so one tool call never floods the model's context. A result
whose JSON text exceeds `max_result_bytes` (in UTF-8 bytes) becomes a `TruncatedResult`.
"""

import json
from typing import TypeGuard

from lugos.core import JsonValue, Tool, ToolContext
from lugos.testing import OfflineAsyncTestCase
from lugos.tools import TruncatedResult, define_tool

from ..support.agents import ANY_OBJECT, call_once


def json_text(value: object) -> str:
    """Return the text of `JSON.stringify(value)` for the values of these tests."""
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def size(text: str) -> int:
    """Return the UTF-8 byte length of a text."""
    return len(text.encode("utf-8"))


async def output_of(tool: Tool[JsonValue]) -> JsonValue:
    """Run `tool` once through an agent and return the output the model received."""
    called = await call_once(tool, answer=None)
    return called.results[0].output


def returning(value: object, max_result_bytes: int) -> Tool[JsonValue]:
    """Return a tool that returns `value`, capped at `max_result_bytes`."""

    def execute(_input: JsonValue, _ctx: ToolContext) -> object:
        return value

    return define_tool(
        name="export_catalogue",
        description="Export the catalogue.",
        input=ANY_OBJECT,
        effect="read",
        max_result_bytes=max_result_bytes,
        execute=execute,
    )


def is_truncated(value: JsonValue) -> TypeGuard[TruncatedResult]:
    """How an application recognises a truncated result."""
    return isinstance(value, dict) and value.get("truncated") is True


class CapTheSizeOfAToolResultTest(OfflineAsyncTestCase):
    """Cap the size of a tool result."""

    async def test_fits(self) -> None:
        """given a tool with maxResultBytes, when its result fits, is exactly the cap, or is
        nothing, then the model receives it unchanged
        """
        small: JsonValue = ["book 0", "book 1"]
        self.assertEqual(await output_of(returning(small, 64)), small)

        exact = "x" * 62  # its JSON text, with the two quotes, is exactly 64 bytes
        self.assertEqual(size(json_text(exact)), 64)
        self.assertEqual(await output_of(returning(exact, 64)), exact)

        self.assertIsNone(await output_of(returning(None, 64)))  # a tool that returns nothing

    async def test_bytes_not_characters(self) -> None:
        """given a result whose text is short in characters but over the cap in UTF-8 bytes, when
        it is returned, then it is truncated, with originalBytes counted in bytes
        """
        masks = "🎭" * 20  # 20 characters, 80 UTF-8 bytes
        output = await output_of(returning(masks, 64))

        self.assertTrue(is_truncated(output))
        assert isinstance(output, dict)
        self.assertEqual(output["originalBytes"], size(json_text(masks)))

    async def test_longest_prefix(self) -> None:
        """FR-TL4: given a result larger than maxResultBytes, with multi-byte and escape-heavy
        text, when it is returned, then the model receives { truncated, originalBytes, preview }:
        valid JSON within the cap once serialized, whose preview is the longest prefix of the JSON
        text that fits and never splits a character
        """
        texts = ["é🎭字" * 200, '"\\\n\t\u0001' * 200, 'a🎭"\\' * 150, "🎭" * 300]
        for text in texts:
            # A sweep of caps, so that some cut lands inside a multi-byte character and an escape.
            for max_result_bytes in range(64, 140):
                output = await output_of(returning({"text": text}, max_result_bytes))
                whole = json_text({"text": text})
                if not is_truncated(output):
                    self.fail(f"not truncated at {max_result_bytes}")

                self.assertEqual(list(output), ["truncated", "originalBytes", "preview"])
                self.assertEqual(output["originalBytes"], size(whole))
                self.assertLessEqual(size(json_text(output)), max_result_bytes)
                self.assertTrue(whole.startswith(output["preview"]))
                following = whole[len(output["preview"])]
                longer = {**output, "preview": output["preview"] + following}
                self.assertGreater(size(json_text(longer)), max_result_bytes)

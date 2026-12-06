# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The size cap measures the reference's `JSON.stringify` text of a result.

The expected text was written by `JSON.stringify` in the reference's runtime (Bun), not by the code
under test.
"""

from lugos.core import JsonValue, ToolContext
from lugos.testing import OfflineAsyncTestCase
from lugos.tools import define_tool

from ..support.agents import ANY_OBJECT, call_once

STRINGIFIED = "[" + "1," * 40 + "10000000000000000,1e-7]"


class JsonTextTest(OfflineAsyncTestCase):
    """The JSON text of a capped result."""

    async def test_numbers(self) -> None:
        """Given a tool capped at 64 bytes that returns integral floats, a large float and an
        exponent, when it is called, then originalBytes and the preview come from the reference's
        text, where 1.0 is 1, 1e16 is 10000000000000000 and 1e-7 is 1e-7
        """
        ones: list[JsonValue] = [1.0] * 40
        value: JsonValue = [*ones, 1e16, 1e-7]

        def execute(_input: JsonValue, _ctx: ToolContext) -> object:
            return value

        tool = define_tool(
            name="export",
            description="Export numbers.",
            input=ANY_OBJECT,
            effect="read",
            max_result_bytes=64,
            execute=execute,
        )
        output = (await call_once(tool, answer=None)).results[0].output
        assert isinstance(output, dict)
        preview = output["preview"]
        assert isinstance(preview, str)
        self.assertEqual(
            (output["originalBytes"], preview), (len(STRINGIFIED), STRINGIFIED[: len(preview)])
        )
        self.assertGreater(len(preview), 0)

    async def test_array_index_keys(self) -> None:
        """Given a tool capped at 64 bytes that returns an object whose array-index keys come
        after another key, when it is called, then the preview starts with the index keys in
        ascending numeric order, as the reference's JSON.stringify text does
        """
        value: JsonValue = {"b": "x" * 80, "10": 1, "2": 2}
        stringified = '{"2":2,"10":1,"b":"' + "x" * 80 + '"}'

        def execute(_input: JsonValue, _ctx: ToolContext) -> object:
            return value

        tool = define_tool(
            name="export",
            description="Export an object.",
            input=ANY_OBJECT,
            effect="read",
            max_result_bytes=64,
            execute=execute,
        )
        output = (await call_once(tool, answer=None)).results[0].output
        assert isinstance(output, dict)
        preview = output["preview"]
        assert isinstance(preview, str)
        self.assertEqual(
            (output["originalBytes"], preview), (len(stringified), stringified[: len(preview)])
        )
        self.assertGreater(len(preview), len('{"2"'))

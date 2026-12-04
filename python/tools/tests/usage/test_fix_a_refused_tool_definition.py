# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/tools/test/usage/fix-a-refused-tool-definition.test.ts
"""Fix a refused tool definition.

Task: fix a tool definition that `define_tool` refuses. A broken definition raises
`LugosConfigError` when the tool is defined, before any agent runs, so it fails at startup.
"""

import json
from datetime import date

from lugos.core import JsonSchema, JsonValue, LugosConfigError, Tool, ToolContext
from lugos.testing import OfflineTestCase
from lugos.tools import ToolInputSchema, define_tool

from ..support.agents import ANY_OBJECT, accept


def nothing(_input: JsonValue, _ctx: ToolContext) -> object:
    """Find no event."""
    return []


def find_events(
    *, max_result_bytes: int | None = None, timeout_ms: float | None = None
) -> Tool[JsonValue]:
    """Return the tool `find_events`, with the given limits."""
    return define_tool(
        name="find_events",
        description="List events in a city.",
        input=ANY_OBJECT,
        effect="read",
        execute=nothing,
        max_result_bytes=max_result_bytes,
        timeout_ms=timeout_ms,
    )


class FixARefusedToolDefinitionTest(OfflineTestCase):
    """Fix a refused tool definition."""

    def test_max_result_bytes(self) -> None:
        """FR-TL5: given a maxResultBytes below the minimum of 64 or not an integer, when
        defineTool is called, then it throws LugosConfigError naming the tool; 64 is accepted
        """
        with self.assertRaisesRegex(LugosConfigError, "find_events"):
            find_events(max_result_bytes=63)
        # What a caller without a type checker could pass: a float where an int is declared.
        not_an_int: int = json.loads("100.5")
        for refused in (not_an_int, True):
            with self.subTest(refused), self.assertRaises(LugosConfigError):
                find_events(max_result_bytes=refused)
        find_events(max_result_bytes=64)

    def test_timeout_ms(self) -> None:
        """given a timeoutMs that is not a positive number, when defineTool is called, then it
        throws LugosConfigError naming the tool
        """
        for timeout_ms in (0, -1, float("nan"), float("inf")):
            with self.subTest(timeout_ms), self.assertRaises(LugosConfigError):
                find_events(timeout_ms=timeout_ms)
        with self.assertRaisesRegex(LugosConfigError, "find_events"):
            find_events(timeout_ms=0)
        find_events(timeout_ms=1)

    def test_date_in_schema(self) -> None:
        """given a schema with a type JSON Schema cannot express, such as a date, when defineTool
        is called, then it throws LugosConfigError: send an ISO string instead
        """
        # A schema built in code can hold a value JSON cannot carry; a type checker may not see it
        # when the schema is assembled from data, as here.
        with_date: JsonSchema = dict(json.loads('{"type": "string"}'), default=date(2026, 1, 1))
        with self.assertRaisesRegex(LugosConfigError, "find_events"):
            define_tool(
                name="find_events",
                description="List events in a city.",
                input=ToolInputSchema(schema=with_date, validate=accept),
                effect="read",
                execute=nothing,
            )
        iso: JsonSchema = {"type": "string", "format": "date", "default": "2026-01-01"}
        define_tool(
            name="find_events",
            description="List events in a city.",
            input=ToolInputSchema(schema=iso, validate=accept),
            effect="read",
            execute=nothing,
        )

    def test_schema_not_an_object(self) -> None:
        """given a Standard Schema whose JSON Schema form is not a JSON object, when defineTool is
        called, then it throws LugosConfigError
        """
        # What a caller without a type checker could pass: a schema read from a file as an array.
        not_an_object: JsonSchema = json.loads("[]")
        with self.assertRaises(LugosConfigError):
            define_tool(
                name="find_events",
                description="List events in a city.",
                input=ToolInputSchema(schema=not_an_object, validate=accept),
                effect="read",
                execute=nothing,
            )

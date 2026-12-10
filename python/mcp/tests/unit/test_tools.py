# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/mcp/test/unit/tools.test.ts
"""A pure rule on an input the wire never carries but the types allow: an inputSchema that is
not a JSON object, so no public seam shows it.
"""

from lugos.core import JsonValue, LugosConfigError
from lugos.mcp._domain.tools import schema_of
from lugos.testing import OfflineTestCase


class PureRulesTest(OfflineTestCase):
    """the pure rules."""

    def test_schema(self) -> None:
        """keeps a JSON inputSchema verbatim and refuses one that is not JSON, naming the tool"""
        input_schema: JsonValue = {
            "type": "object",
            "properties": {"tags": {"type": "array", "items": []}},
        }
        self.assertIs(schema_of("tagged", input_schema), input_schema)
        with self.assertRaises(LugosConfigError):
            schema_of("odd", {"default": object()})
        with self.assertRaisesRegex(LugosConfigError, "odd"):
            schema_of("odd", "object")

# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Compare JSON across languages.

Task: tell whether two JSON values are the same, whatever wrote them. `canonical` writes a value
as RFC 8785 text (keys sorted by UTF-16 code units, no spaces, numbers in their shortest form), so
that a record written by Python equals the one another lugos implementation wrote, byte for byte.
Guide: python/testing/README.md, API surface, `canonical`.
"""

from lugos.core import JsonValue
from lugos.testing import OfflineTestCase, canonical


class CompareJsonAcrossLanguagesTest(OfflineTestCase):
    """Compare JSON across languages."""

    def test_canonical_text(self) -> None:
        """given values that differ only in key order, spacing and number spelling, when they are
        written with canonical, then the texts are equal, in RFC 8785's form
        """
        written_here: JsonValue = {
            "runId": "run-1",
            "usage": {"outputTokens": 5, "inputTokens": 10.0},
        }
        written_elsewhere: JsonValue = {
            "usage": {"inputTokens": 10, "outputTokens": 5},
            "runId": "run-1",
        }
        self.assertEqual(canonical(written_here), canonical(written_elsewhere))
        self.assertEqual(
            canonical(written_here), '{"runId":"run-1","usage":{"inputTokens":10,"outputTokens":5}}'
        )
        # Numbers take JavaScript's shortest form; keys sort by UTF-16 code units, not code points.
        self.assertEqual(canonical([1e21, 1e-7, 0.5, -0.0]), "[1e+21,1e-7,0.5,0]")
        self.assertEqual(canonical({"דּ": 1, "\U0001f600": 2}), '{"\U0001f600":2,"דּ":1}')

# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The Python canonicalizer against the reference's canonical JSON cases (ADR 0018, section 3)."""

import json
from pathlib import Path

from lugos.testing import OfflineTestCase, canonical

FIXTURES = Path(__file__).resolve().parents[4] / "conformance" / "fixtures"


class CanonicalJsonTest(OfflineTestCase):
    """`canonical` writes RFC 8785 text, as `scripts/conformance/canonical.ts` does."""

    def test_every_jcs_case(self) -> None:
        """FR-LANG3: given conformance/fixtures/jcs.json, when the Python canonicalizer runs on
        every input, then each output equals the case's canonical text byte for byte
        """
        cases = json.loads((FIXTURES / "jcs.json").read_text("utf-8"))["cases"]
        self.assertGreaterEqual(len(cases), 19)
        for case in cases:
            with self.subTest(case["name"]):
                written = canonical(json.loads(case["input"]))
                self.assertEqual(
                    written.encode("utf-8", "surrogatepass"),
                    case["canonical"].encode("utf-8", "surrogatepass"),
                )

    def test_lone_surrogates_and_non_finite_numbers(self) -> None:
        """A lone surrogate is escaped as JSON.stringify does; a non-finite number has no text."""
        self.assertEqual(canonical("a\ud800b"), '"a\\ud800b"')
        self.assertEqual(canonical({"\udc00": 1, "😀": 2}), '{"😀":2,"\\udc00":1}')
        with self.assertRaises(ValueError):
            canonical(float("nan"))

    def test_large_integers_are_written_as_doubles(self) -> None:
        """An integer at or beyond 1e21 is written as the double JavaScript would hold."""
        self.assertEqual(canonical(10**21), "1e+21")
        self.assertEqual(canonical(-(10**20)), "-100000000000000000000")
        self.assertEqual(canonical([True, None, 2]), "[true,null,2]")

    def test_integers_are_rounded_to_doubles(self) -> None:
        """An integer past 2**53 is written as the double it rounds to, as the reference's
        canonicalize writes 2**60, -(2**60) and 2**53 + 1; one past the double range has no text
        """
        self.assertEqual(canonical(2**60), "1152921504606847000")
        self.assertEqual(canonical(-(2**60)), "-1152921504606847000")
        self.assertEqual(canonical(2**53 + 1), "9007199254740992")
        with self.assertRaises(ValueError):
            canonical(10**400)

# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""`seeded_random` against the reference's draws (ADR 0018, section 3)."""

import json
from pathlib import Path

from lugos.testing import OfflineTestCase, seeded_random

FIXTURES = Path(__file__).resolve().parents[4] / "conformance" / "fixtures"


class SeededRandomTest(OfflineTestCase):
    """`seeded_random` reproduces the reference's generator, so that property cases are shared."""

    def test_reference_draws(self) -> None:
        """Given conformance/fixtures/seeded.json, when seeded_random draws from its seed, then the
        first 10,000 draws equal the reference's exactly
        """
        fixture = json.loads((FIXTURES / "seeded.json").read_text("utf-8"))
        self.assertEqual(fixture["seed"], 1414)
        random = seeded_random(fixture["seed"])
        draws = [random.next() for _ in fixture["draws"]]
        self.assertEqual(len(draws), 10_000)
        self.assertEqual(draws, fixture["draws"])

    def test_int_and_pick(self) -> None:
        """int(low, high) is low plus the floor of a draw times the range's size, and pick takes
        the element of int(0, n - 1); an empty sequence raises
        """
        draws = json.loads((FIXTURES / "seeded.json").read_text("utf-8"))["draws"]
        random = seeded_random(1414)
        # The reference's formulas: min + Math.floor(next() * (max - min + 1)).
        self.assertEqual(random.int(1, 6), 1 + int(draws[0] * 6))
        self.assertEqual(random.int(-2, 3), -2 + int(draws[1] * 6))
        self.assertEqual(random.pick(["a", "b", "c"]), "abc"[int(draws[2] * 3)])
        with self.assertRaisesRegex(ValueError, "empty"):
            random.pick([])

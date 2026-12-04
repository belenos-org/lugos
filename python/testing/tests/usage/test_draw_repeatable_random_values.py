# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/testing/test/usage/draw-repeatable-random-values.test.ts
"""Task: draw random values that are the same on every run, with seeded_random.

A test built on random inputs (shuffled tool results, sampled questions) is then repeatable.
"""

from lugos.testing import OfflineTestCase, SeededRandom, seeded_random


def _draw(seed: int) -> tuple[float, int, str]:
    random = seeded_random(seed)
    return (random.next(), random.int(1, 6), random.pick(["a", "b", "c"]))


class DrawRepeatableRandomValuesTest(OfflineTestCase):
    """Draw repeatable random values."""

    def test_same_seed(self) -> None:
        """given two generators with the same seed, when they draw, then they give the same
        sequence; another seed gives another one
        """
        self.assertEqual(_draw(42), _draw(42))
        self.assertNotEqual(_draw(42), _draw(43))
        # Small seeds differ too.
        self.assertNotEqual(_draw(1), _draw(2))
        self.assertIsInstance(seeded_random(1), SeededRandom)

    def test_ranges(self) -> None:
        """given a generator, when it draws many values, then next() stays in [0, 1), int(min,
        max) reaches both bounds, and pick reaches every element
        """
        random = seeded_random(7)
        for _ in range(500):
            value = random.next()
            self.assertTrue(0 <= value < 1)
            self.assertIn(random.int(-2, 3), range(-2, 4))
        self.assertEqual(sorted({random.int(1, 3) for _ in range(200)}), [1, 2, 3])
        self.assertEqual(
            sorted({random.pick(["x", "y", "z"]) for _ in range(200)}), ["x", "y", "z"]
        )

    def test_empty(self) -> None:
        """given an empty array, when pick is called, then it throws"""
        with self.assertRaisesRegex(ValueError, "empty"):
            seeded_random(1).pick([])

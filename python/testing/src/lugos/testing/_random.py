# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""A seeded pseudo-random generator (mulberry32) for generated test cases, as the reference's."""

import math
from collections.abc import Sequence
from typing import TypeVar

_T = TypeVar("_T")

_MASK = 0xFFFFFFFF


class SeededRandom:
    """A deterministic sequence of pseudo-random draws."""

    def __init__(self, seed: int) -> None:
        """Start the sequence of `seed`."""
        self._state = seed & _MASK

    def next(self) -> float:
        """Return a float in [0, 1)."""
        # The reference's 32-bit arithmetic, on unsigned values: the bits are the same.
        self._state = (self._state + 0x6D2B79F5) & _MASK
        t = self._state
        t = ((t ^ (t >> 15)) * (t | 1)) & _MASK
        t ^= (t + ((t ^ (t >> 7)) * (t | 61))) & _MASK
        return ((t ^ (t >> 14)) & _MASK) / 4294967296

    def int(self, low: int, high: int) -> int:
        """Return an integer in [low, high]."""
        return low + math.floor(self.next() * (high - low + 1))

    def pick(self, items: Sequence[_T]) -> _T:
        """Return one element of a non-empty sequence; raise `ValueError` on an empty one."""
        if not items:
            raise ValueError("seeded_random: cannot pick from an empty sequence")
        return items[self.int(0, len(items) - 1)]


def seeded_random(seed: int) -> SeededRandom:
    """Return a generator whose draws depend only on `seed`: the same seed gives the same draws."""
    return SeededRandom(seed)

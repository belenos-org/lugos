# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/testing/test/usage/pin-the-clock-and-ids.test.ts
"""Task: make a run repeatable by pinning its time and ids with fixed_clock and sequential_ids.

Without them an agent reads the system time and draws random UUIDs, so two runs of the same test
differ. The test of an agent run with both waits for the agent's clock option (T8a).
"""

from datetime import UTC, datetime

from lugos.core import Clock
from lugos.testing import OfflineTestCase, fixed_clock


class PinTheClockTest(OfflineTestCase):
    """Pin the clock."""

    def test_fixed_clock(self) -> None:
        """given fixedClock(start, step), when now() is read, then it returns start first and
        advances by step on each reading; without a step it never advances
        """
        clock: Clock = fixed_clock(10, 5)
        self.assertEqual([clock.now(), clock.now(), clock.now()], [10, 15, 20])

        # The most common surprise: a clock without a step stays at start, so every duration is 0.
        frozen = fixed_clock(int(datetime(2026, 1, 1, tzinfo=UTC).timestamp() * 1000))
        self.assertEqual(frozen.now() - frozen.now(), 0)

        # Each clock keeps its own time.
        a = fixed_clock(3)
        b = fixed_clock(100, 1)
        self.assertEqual([a.now(), b.now(), a.now(), b.now()], [3, 100, 3, 101])

# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The managed memory conversation store's clock gives integer milliseconds (divergence D-20).

A clock that gives a float, such as `time.time() * 1000`, would stamp a time that the store's
cursors cannot write back, so the next page would be refused. The store refuses the append
instead, with `LugosConfigError`, and keeps what it held.
"""

import json

from lugos.core import Clock, ConversationExchange, LugosConfigError
from lugos.testing import OfflineAsyncTestCase, memory_conversation_store


class FloatClock:
    """A clock that reads a float, as `time.time() * 1000` does.

    Pyright refuses a clock typed to return a float, so the time comes from untyped data, as it
    would from code that pyright does not check.
    """

    def now(self) -> int:
        """Return a fractional time."""
        time: int = json.loads("1.5")
        return time


class TurningClock:
    """A clock that reads `start` until `turn` is called, then a float."""

    def __init__(self, start: int) -> None:
        """Read `start` first."""
        self._time = start

    def turn(self) -> None:
        """Read a fractional time from now on."""
        self._time = json.loads("2.5")

    def now(self) -> int:
        """Return the current time."""
        return self._time


class ClockTimesTest(OfflineAsyncTestCase):
    """The times the managed memory conversation store stamps."""

    async def test_float_clock_is_refused(self) -> None:
        """Given a managed memory conversation store whose clock gives a float, when an exchange
        is appended, then LugosConfigError names the integer milliseconds and nothing is kept
        """
        clock: Clock = FloatClock()
        store = memory_conversation_store(clock)
        exchange = ConversationExchange(run_id="r1", input="Q", output="A")
        with self.assertRaisesRegex(LugosConfigError, "integer milliseconds"):
            await store.append("c1", exchange)
        self.assertEqual(await store.load("c1", 10), [])
        self.assertEqual(await store.list({"limit": 10}), {"items": []})

    async def test_duplicate_append_does_not_read_the_clock(self) -> None:
        """Given a managed memory conversation store holding an exchange of run r1, when its clock
        turns to a float and the same exchange is appended again, then the append is a no-op, as
        the reference's, which reads the clock only for a new exchange, and nothing changes
        """
        clock = TurningClock(1_000)
        store = memory_conversation_store(clock)
        exchange = ConversationExchange(run_id="r1", input="Q", output="A")
        await store.append("c1", exchange)
        clock.turn()
        await store.append("c1", exchange)
        self.assertEqual(await store.load("c1", 10), [exchange])
        self.assertEqual(
            await store.list({"limit": 10}),
            {"items": [{"id": "c1", "updated_at": 1_000, "labels": {}}]},
        )

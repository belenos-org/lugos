# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/testing/test/usage/pin-the-clock-and-ids.test.ts
"""Task: make a run repeatable by pinning its time and ids with fixed_clock and sequential_ids.

Without them an agent reads the system time and draws random UUIDs, so two runs of the same test
differ. FR-K1 (test_script_a_model.py) shows them beside a scripted model.
"""

import json
from datetime import UTC, datetime

from lugos.core import (
    AgentEvent,
    Budget,
    Clock,
    FinishPart,
    FinishReason,
    IdGen,
    RunStarted,
    TextDelta,
    TextDeltaPart,
    define_agent,
    event_to_json,
)
from lugos.testing import (
    OfflineAsyncTestCase,
    OfflineTestCase,
    fake_model,
    fixed_clock,
    sequential_ids,
)


class PinTheIdsTest(OfflineAsyncTestCase):
    """Pin the clock and the ids of a run."""

    async def test_same_events_twice(self) -> None:
        """given an agent with fixedClock and sequentialIds, when the same test runs twice, then
        both runs emit the same events, byte for byte, with ids run-1, run-2…; without a prefix
        the ids are id-1, id-2…, and each generator counts on its own
        """

        async def run_once() -> list[AgentEvent]:
            agent = define_agent(
                name="greeter",
                model=fake_model(
                    [
                        (
                            TextDeltaPart(delta="Hi"),
                            FinishPart(finish_reason=FinishReason(unified="stop")),
                        )
                    ]
                ),
                budget=Budget(max_steps=1),
                clock=fixed_clock(int(datetime(2026, 1, 1, tzinfo=UTC).timestamp() * 1000), 1_000),
                ids=sequential_ids("run-"),
            )
            return [event async for event in agent.run("Hello")]

        first = await run_once()
        self.assertEqual(
            json.dumps([event_to_json(event) for event in await run_once()]),
            json.dumps([event_to_json(event) for event in first]),
        )
        started = first[0]
        assert isinstance(started, RunStarted)
        self.assertEqual(started.run_id, "run-1")
        delta = next(event for event in first if isinstance(event, TextDelta))
        self.assertEqual(delta.message_id, "run-2")

        # Without a prefix, ids are id-1, id-2…; each generator counts on its own.
        ids: IdGen = sequential_ids()
        self.assertEqual([ids.next(), ids.next()], ["id-1", "id-2"])
        messages = sequential_ids("msg_")
        runs = sequential_ids("run_")
        self.assertEqual(
            [messages.next(), runs.next(), messages.next()], ["msg_1", "run_1", "msg_2"]
        )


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

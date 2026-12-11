# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""A scored agent leaves no follower on a long-lived signal once its runs end (review 2026-12-11,
SDK-02).
"""

import gc
from collections.abc import Sequence

from lugos.core import (
    AbortController,
    AbortSignal,
    Agent,
    Budget,
    FinishPart,
    FinishReason,
    ModelStreamPart,
    TextDeltaPart,
    define_agent,
)
from lugos.evals import Feedback, scored_agent
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock

RUNS = 1_000
TURN: list[ModelStreamPart] = [
    TextDeltaPart(delta="Hi."),
    FinishPart(finish_reason=FinishReason(unified="stop")),
]


def greeter() -> Agent:
    """Return an agent whose model answers 1,000 runs."""
    return define_agent(name="greeter", model=fake_model([TURN] * RUNS), budget=Budget(max_steps=2))


def followers(signal: AbortSignal) -> int:
    """Count the combined signals `signal` still holds."""
    gc.collect()
    return len(vars(signal)["_followers"])


def drop(_records: Sequence[Feedback]) -> None:
    """Accept the records and keep nothing."""


class AbortFollowersTest(OfflineAsyncTestCase):
    """A scored agent leaves no follower on a long-lived signal."""

    async def test_runs(self) -> None:
        """given one long-lived signal passed to 1,000 runs of a scored agent, when they end and
        their scoring is flushed, then it holds 0 followers
        """
        shutdown = AbortController()
        agent = scored_agent(
            greeter(), scorers=[], sample=lambda _run: True, sink=drop, clock=fixed_clock(0)
        )

        for _ in range(RUNS):
            result = await agent.run("Hello", signal=shutdown.signal).result
            self.assertEqual(result.stop_reason, "end")
        await agent.flush()

        self.assertEqual(followers(shutdown.signal), 0)

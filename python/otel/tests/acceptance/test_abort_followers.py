# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""A traced agent leaves no follower on a long-lived signal once its runs end (review 2026-12-11,
SDK-02).
"""

import gc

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
from lugos.otel import traced_agent
from lugos.testing import OfflineAsyncTestCase, fake_model

from ..support.recording import RecordingTracer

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


class AbortFollowersTest(OfflineAsyncTestCase):
    """A traced agent leaves no follower on a long-lived signal."""

    async def test_runs(self) -> None:
        """given one long-lived signal passed to 1,000 runs of a traced agent, when they end, then
        it holds 0 followers
        """
        shutdown = AbortController()
        agent = traced_agent(greeter(), tracer=RecordingTracer())

        for _ in range(RUNS):
            result = await agent.run("Hello", signal=shutdown.signal).result
            self.assertEqual(result.stop_reason, "end")

        self.assertEqual(followers(shutdown.signal), 0)

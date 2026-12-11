# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""A long-lived signal keeps no follower of a run that has ended (review 2026-12-11, SDK-02).

`AbortSignal.any` holds the combined signal weakly, as the platform's `AbortSignal.any` does: once
nothing else holds it, the source signal forgets it. A server that passes one shutdown signal to
every run therefore holds nothing per run once the run has ended.
"""

import gc
from collections.abc import AsyncIterator

from lugos.core import (
    AbortController,
    AbortSignal,
    Budget,
    FinishPart,
    FinishReason,
    ModelRequest,
    ModelStreamPart,
    TextDeltaPart,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase

RUNS = 1_000


class Greeter:
    """A model that answers every model call with one text and keeps nothing of it."""

    id = "test:greeter"

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Yield the reply."""
        yield TextDeltaPart(delta="Hi.")
        yield FinishPart(finish_reason=FinishReason(unified="stop"))


def followers(signal: AbortSignal) -> int:
    """Count the combined signals `signal` still holds."""
    gc.collect()
    return len(vars(signal)["_followers"])


class AbortFollowersTest(OfflineAsyncTestCase):
    """A long-lived signal keeps no follower of a run that has ended."""

    async def test_dropped_combinations(self) -> None:
        """Given one long-lived signal, when 1,000 combinations of it are made and dropped, then it
        holds 0 followers
        """
        shutdown = AbortController()
        for _ in range(RUNS):
            AbortSignal.any((shutdown.signal, AbortController().signal))

        self.assertEqual(followers(shutdown.signal), 0)

    async def test_kept_combinations_fire(self) -> None:
        """Given a combination held by the caller and a combination of a combination whose middle
        is dropped, when the long-lived signal fires, then both fire with its reason
        """
        shutdown = AbortController()
        kept = AbortSignal.any((shutdown.signal,))
        nested = AbortSignal.any((AbortSignal.any((shutdown.signal,)), AbortController().signal))
        gc.collect()

        reason = RuntimeError("the server stops")
        shutdown.abort(reason)

        self.assertIs(kept.reason, reason)
        self.assertIs(nested.reason, reason)
        self.assertEqual(followers(shutdown.signal), 0)

    async def test_already_fired(self) -> None:
        """Given a fired signal, when it is combined, then the combination has fired with its
        reason
        """
        stopped = AbortController()
        reason = RuntimeError("stopped")
        stopped.abort(reason)

        combined = AbortSignal.any((AbortController().signal, stopped.signal))

        self.assertIs(combined.reason, reason)

    async def test_runs(self) -> None:
        """Given one long-lived signal passed to 1,000 runs of agent.run, when they end, then it
        holds 0 followers, and it still aborts a later run
        """
        shutdown = AbortController()
        agent = define_agent(name="greeter", model=Greeter(), budget=Budget(max_steps=2))

        for _ in range(RUNS):
            result = await agent.run("Hello", signal=shutdown.signal).result
            self.assertEqual(result.stop_reason, "end")

        self.assertEqual(followers(shutdown.signal), 0)
        later = agent.run("Hello", signal=shutdown.signal)
        shutdown.abort()
        self.assertEqual((await later.result).stop_reason, "aborted")

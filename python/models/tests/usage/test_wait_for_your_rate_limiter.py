# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/models/test/usage/wait-for-your-rate-limiter.test.ts
"""Task: keep your model calls under a provider's limits, with a limiter of your own.

`rate_limited` waits for `acquire` before each model call and calls the `release` it returns
exactly once, however the stream ends.
"""

import asyncio
from collections.abc import Callable

from lugos.core import (
    AbortController,
    AbortSignal,
    Budget,
    FinishPart,
    FinishReason,
    ModelRequest,
    ModelStreamPart,
    ReportedUsage,
    TextDeltaPart,
    define_agent,
)
from lugos.models import RateLimiter, rate_limited
from lugos.testing import OfflineAsyncTestCase, fake_model


def answer(text: str) -> list[ModelStreamPart]:
    """Return a reply that reports its usage."""
    return [
        TextDeltaPart(delta=text),
        FinishPart(
            finish_reason=FinishReason(unified="stop"),
            usage=ReportedUsage(input_tokens=30, output_tokens=4),
        ),
    ]


class OneAtATime:
    """A limiter of one model call at a time, that also counts the tokens reported."""

    def __init__(self) -> None:
        """Start with the slot free."""
        self.free = asyncio.Event()
        self.free.set()
        self.used: list[ReportedUsage] = []

    async def acquire(self, _request: ModelRequest, signal: AbortSignal) -> Callable[[], None]:
        """Wait for the slot, then take it; the release frees it."""
        while not self.free.is_set():
            signal.throw_if_aborted()
            await self.free.wait()
        signal.throw_if_aborted()
        self.free.clear()
        return self.free.set

    def record(self, usage: ReportedUsage, _request: ModelRequest) -> None:
        """Count the reported usage."""
        self.used.append(usage)


class WaitForYourRateLimiterTest(OfflineAsyncTestCase):
    """wait for your rate limiter"""

    async def test_one_after_the_other(self) -> None:
        """given rateLimited over a model and a limiter of one model call at a time, when two runs
        start together, then both answer, one after the other, and the limiter sees each usage
        """
        slot = OneAtATime()
        limiter = RateLimiter(acquire=slot.acquire, record=slot.record)
        model = rate_limited(fake_model([answer("First."), answer("Second.")]), limiter)
        agent = define_agent(name="support", model=model, budget=Budget(max_steps=1))

        results = await asyncio.gather(agent.run("One").result, agent.run("Two").result)

        self.assertEqual([result.output for result in results], ["First.", "Second."])
        self.assertEqual(
            slot.used,
            [
                ReportedUsage(input_tokens=30, output_tokens=4),
                ReportedUsage(input_tokens=30, output_tokens=4),
            ],
        )

    async def test_stopped_while_waiting(self) -> None:
        """given a limiter with no free slot, when the run is stopped while it waits, then the
        limiter rejects with the signal reason, the model is never called and the run ends aborted
        """
        provider = fake_model([answer("Never.")])
        queued = asyncio.Event()

        async def acquire(_request: ModelRequest, signal: AbortSignal) -> None:
            # No slot ever comes free here; on abort, a limiter must raise signal.reason.
            queued.set()
            await signal.wait()
            signal.throw_if_aborted()

        model = rate_limited(provider, RateLimiter(acquire=acquire))
        controller = AbortController()
        agent = define_agent(name="support", model=model, budget=Budget(max_steps=1))

        outcome = agent.run("Hi", signal=controller.signal).result
        await queued.wait()
        controller.abort()
        result = await outcome

        self.assertEqual(result.stop_reason, "aborted")
        self.assertEqual(provider.requests, ())

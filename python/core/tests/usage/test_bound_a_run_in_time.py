# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Bound a run in time.

Task: give a run a deadline. lugos sets no time limit: no timer runs unless the caller starts one.
`timeout_signal(ms)` is that timer, the counterpart of the platform's `AbortSignal.timeout` that
the reference uses: a signal that fires after `ms` milliseconds with a `TimeoutError`, on the
running event loop. Passed as the run's signal, it ends the run with stop reason `aborted`.
Guide: the package README, "Bound a run in time".
"""

import asyncio
from collections.abc import AsyncIterator

from lugos.core import (
    AbortSignal,
    Budget,
    ModelRequest,
    ModelStreamPart,
    define_agent,
    timeout_signal,
)
from lugos.testing import OfflineAsyncTestCase


class Silent:
    """A model that never answers: it waits for its signal, as a silent endpoint would."""

    id = "example:silent"

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Wait for the signal, then raise its reason."""
        await signal.wait()
        signal.throw_if_aborted()
        for part in ():  # never reached: a model that never answers yields no part
            yield part


class BoundARunInTimeTest(OfflineAsyncTestCase):
    """Bound a run in time."""

    async def test_signal(self) -> None:
        """given timeout_signal(ms), when ms pass, then the signal fires with a TimeoutError and
        not before
        """
        signal = timeout_signal(20)
        self.assertFalse(signal.aborted)

        waiter = asyncio.ensure_future(signal.wait())
        await asyncio.wait([waiter], timeout=5)
        waiter.cancel()

        self.assertTrue(signal.aborted)
        self.assertIsInstance(signal.reason, TimeoutError)
        self.assertEqual(str(signal.reason), "The operation timed out.")

    async def test_run(self) -> None:
        """given a run whose signal is timeout_signal(ms) and a model that never answers, when ms
        pass, then the run ends with stop reason aborted
        """
        agent = define_agent(name="waiter", model=Silent(), budget=Budget(max_steps=4))

        result = await asyncio.wait_for(agent.run("Hi", signal=timeout_signal(20)).result, 5)

        self.assertEqual(result.stop_reason, "aborted")

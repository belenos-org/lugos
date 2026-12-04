# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""`AbortController` and `AbortSignal`, the cooperative abort of the ports (ADR 0018, section 6)."""

import asyncio

from lugos.core import AbortController, AbortError
from lugos.testing import OfflineAsyncTestCase


class AbortTest(OfflineAsyncTestCase):
    """A controller fires its signal once, with a reason the signal gives back unwrapped."""

    async def test_abort_fires_the_signal_once(self) -> None:
        """Given a controller, when it aborts with a reason and then again, then the signal is
        aborted, holds the first reason, raises it unwrapped, and wakes a waiting task
        """
        controller = AbortController()
        signal = controller.signal
        self.assertFalse(signal.aborted)
        self.assertIsNone(signal.reason)
        signal.throw_if_aborted()
        waiting = asyncio.ensure_future(signal.wait())
        await asyncio.sleep(0)
        self.assertFalse(waiting.done())

        reason = RuntimeError("the user left")
        controller.abort(reason)
        controller.abort(RuntimeError("later"))
        await asyncio.wait_for(waiting, 1)
        self.assertTrue(signal.aborted)
        self.assertIs(signal.reason, reason)
        with self.assertRaises(RuntimeError) as raised:
            signal.throw_if_aborted()
        self.assertIs(raised.exception, reason)

    async def test_abort_without_a_reason(self) -> None:
        """Given a controller, when it aborts with no reason, then the reason is an AbortError"""
        controller = AbortController()
        controller.abort()
        self.assertIsInstance(controller.signal.reason, AbortError)
        self.assertEqual(str(controller.signal.reason), "This operation was aborted")

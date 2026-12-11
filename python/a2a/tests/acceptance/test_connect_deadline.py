# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""connect_a2a takes the caller's signal, so an agent that never answers cannot hold it.

lugos sets no request timeout (D-57): the agent card is read through the caller's transport with
this signal, and once it fires `connect_a2a` raises its reason, unwrapped, as an aborted model call
does. `timeout_signal(ms)` gives a deadline.
"""

from lugos.a2a import connect_a2a
from lugos.core import AbortController, AbortSignal, HttpRequest, HttpResponse, timeout_signal
from lugos.testing import OfflineAsyncTestCase

URL = "https://agents.example.com/a2a"


class Silent:
    """A transport whose agent never answers: a send ends only when its signal fires."""

    def __init__(self) -> None:
        """No request yet."""
        self.signals: list[AbortSignal] = []

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Wait for the signal, then raise its reason."""
        self.signals.append(signal)
        await signal.wait()
        signal.throw_if_aborted()
        raise AssertionError("unreachable: the signal fired")


class ConnectDeadlineTest(OfflineAsyncTestCase):
    """connect_a2a and the caller's signal."""

    async def test_deadline(self) -> None:
        """given an agent that never answers, when connect_a2a runs with a deadline signal, then
        it raises the signal's reason, a TimeoutError, once the deadline passes
        """
        transport = Silent()

        with self.assertRaises(TimeoutError):
            await connect_a2a(url=URL, transport=transport, signal=timeout_signal(20))

        self.assertEqual(len(transport.signals), 1)
        self.assertTrue(transport.signals[0].aborted)

    async def test_aborted(self) -> None:
        """given a signal that has already fired, when connect_a2a runs, then it raises the
        reason, unwrapped, and sends nothing
        """
        transport = Silent()
        controller = AbortController()
        left = RuntimeError("the user left")
        controller.abort(left)

        with self.assertRaises(RuntimeError) as raised:
            await connect_a2a(url=URL, transport=transport, signal=controller.signal)

        self.assertIs(raised.exception, left)
        self.assertEqual(transport.signals, [])

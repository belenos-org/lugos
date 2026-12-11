# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""connect_mcp takes the caller's signal, so a server that never answers cannot hold it.

lugos sets no request timeout (D-52, D-57): the connection's requests (`server/discover`,
`tools/list`) go through the caller's transport with this signal, and once it fires `connect_mcp`
raises its reason, unwrapped, as an aborted model call does. `timeout_signal(ms)` gives a deadline.
"""

from lugos.core import AbortController, AbortSignal, HttpRequest, HttpResponse, timeout_signal
from lugos.mcp import connect_mcp
from lugos.testing import OfflineAsyncTestCase

URL = "https://tools.example.com/mcp"


class Silent:
    """A transport whose server never answers: a send ends only when its signal fires."""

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
    """connect_mcp and the caller's signal."""

    async def test_deadline(self) -> None:
        """given a server that never answers, when connect_mcp runs with a deadline signal, then
        it raises the signal's reason, a TimeoutError, once the deadline passes
        """
        transport = Silent()

        with self.assertRaises(TimeoutError):
            await connect_mcp(url=URL, transport=transport, signal=timeout_signal(20))

        self.assertEqual(len(transport.signals), 1)
        self.assertTrue(transport.signals[0].aborted)

    async def test_aborted(self) -> None:
        """given a signal that has already fired, when connect_mcp runs, then it raises the
        reason, unwrapped, and sends nothing
        """
        transport = Silent()
        controller = AbortController()
        left = RuntimeError("the user left")
        controller.abort(left)

        with self.assertRaises(RuntimeError) as raised:
            await connect_mcp(url=URL, transport=transport, signal=controller.signal)

        self.assertIs(raised.exception, left)
        self.assertEqual(transport.signals, [])

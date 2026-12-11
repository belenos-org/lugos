# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""`stdlib_transport()` against a loopback HTTP server started by the test (FR-LANG43, T9a part).

The server listens on 127.0.0.1 behind a nested `deny_network` instance that lets only its port
through; every other attempt is refused and recorded there, so the suite-wide denial stays empty.
"""

import asyncio
import gc
import threading
import time
import warnings
from collections.abc import AsyncIterator

from lugos.core import AbortController, HttpRequest
from lugos.provider_http import stdlib_transport
from lugos.testing import NetworkAttempt, OfflineAsyncTestCase

from .. import SUITE_DENIAL
from ..support.loopback import Loopback, held, socket_functions


async def next_chunk(body: AsyncIterator[bytes]) -> bytes:
    """Read one chunk, failing rather than hanging."""
    return await asyncio.wait_for(anext(body), 3)


class StdlibTransportTest(OfflineAsyncTestCase):
    """The standard-library transport, on the transport alone."""

    def setUp(self) -> None:
        """Start the loopback server and its nested denial."""
        super().setUp()
        self.suite_attempts = len(SUITE_DENIAL.attempts)
        self.loopback = Loopback()

    def tearDown(self) -> None:
        """Stop the server and restore the nested denial, then check the suite-wide one."""
        self.loopback.stop()
        super().tearDown()

    async def test_loopback(self) -> None:
        """FR-LANG43: given stdlib_transport(), a loopback HTTP server started inside the test and
        a nested deny_network instance that allows 127.0.0.1 and the server's port, when the
        transport sends a request whose body streams in chunks, then requests answered 429 and
        500, then one aborted during a slow body, then one to another port, then the chunks arrive
        as the server writes them, each status and header reaches the response unchanged, the
        abort closes the socket and the send returns within one second, the other port is refused
        and recorded in the nested instance's attempts, the suite-level attempts stay empty, and
        the nested instance is restored after the test
        """
        transport = stdlib_transport()
        signal = AbortController().signal

        # The chunks arrive as the server writes them: the first before the second is written.
        response = await transport.send(HttpRequest(url=f"{self.loopback.url}/stream"), signal)
        self.assertEqual(response.status, 200)
        self.assertEqual(response.headers.get("content-type"), "text/event-stream")
        self.assertEqual(await next_chunk(response.body), b"first")
        self.assertFalse(self.loopback.second_written.is_set())
        self.loopback.release.set()
        self.assertEqual(b"".join([chunk async for chunk in response.body]), b"second")

        # Each status and header reaches the response unchanged.
        for status in (429, 500):
            response = await transport.send(
                HttpRequest(url=f"{self.loopback.url}/status/{status}"), signal
            )
            self.assertEqual(response.status, status)
            self.assertEqual(
                {
                    name: response.headers[name]
                    for name in ("retry-after", "x-request-id", "content-type")
                },
                {"retry-after": "7", "x-request-id": "r-1", "content-type": "application/json"},
            )
            self.assertEqual(
                b"".join([chunk async for chunk in response.body]), b'{"error":{"message":"no"}}'
            )

        # The abort closes the socket, and the send returns within one second.
        controller = AbortController()
        reason = RuntimeError("stop")
        response = await transport.send(
            HttpRequest(url=f"{self.loopback.url}/slow"), controller.signal
        )
        self.assertEqual(await next_chunk(response.body), b"start")
        started = time.monotonic()
        asyncio.get_running_loop().call_later(0.1, controller.abort, reason)
        with self.assertRaises(RuntimeError) as raised:
            await next_chunk(response.body)
        self.assertIs(raised.exception, reason)
        self.assertLess(time.monotonic() - started, 1.0)
        self.assertTrue(await asyncio.to_thread(self.loopback.closed.wait, 1.0))

        # Another port is refused, and recorded in the nested instance only.
        port = self.loopback.port
        other = f"127.0.0.1:{port + 1 if port < 65535 else port - 1}"
        with self.assertRaisesRegex(ConnectionRefusedError, f"to {other} refused"):
            await transport.send(HttpRequest(url=f"http://{other}/"), signal)
        self.assertEqual(
            self.loopback.denial.attempts,
            (NetworkAttempt(api="create_connection", target=other),),
        )
        self.assertEqual(len(SUITE_DENIAL.attempts), self.suite_attempts)

        # The nested instance is restored after the test.
        await asyncio.to_thread(self.loopback.stop)
        self.assertEqual(socket_functions(), self.loopback.functions_before)

    async def test_request(self) -> None:
        """FR-LANG43: given the loopback server, when the transport posts a body with headers,
        then the server receives the method, the path and query, the headers and the body
        unchanged, and the response streams them back
        """
        response = await stdlib_transport().send(
            HttpRequest(
                url=f"{self.loopback.url}/echo?api-version=1",
                method="POST",
                headers={"Content-Type": "application/json", "X-Lugos": "a b"},
                body=b'{"q":"\xc3\xa9t\xc3\xa9"}',
            ),
            AbortController().signal,
        )
        self.assertEqual(response.status, 200)
        self.assertEqual(
            b"".join([chunk async for chunk in response.body]), b'{"q":"\xc3\xa9t\xc3\xa9"}'
        )
        [(method, path, headers, body)] = self.loopback.requests
        self.assertEqual(
            (method, path, body), ("POST", "/echo?api-version=1", b'{"q":"\xc3\xa9t\xc3\xa9"}')
        )
        self.assertEqual(
            (headers["content-type"], headers["x-lugos"], headers["content-length"]),
            ("application/json", "a b", "13"),
        )

    async def test_abort_before_the_response(self) -> None:
        """FR-LANG43: given a server that never answers, and a signal fired before the send, when
        the transport sends, then the abort closes the socket and the send raises the signal's
        reason within one second; an aborted signal sends nothing
        """
        controller = AbortController()
        reason = RuntimeError("stop")
        asyncio.get_running_loop().call_later(0.1, controller.abort, reason)
        started = time.monotonic()
        with self.assertRaises(RuntimeError) as raised:
            await stdlib_transport().send(
                HttpRequest(url=f"{self.loopback.url}/hang"), controller.signal
            )
        self.assertIs(raised.exception, reason)
        self.assertLess(time.monotonic() - started, 1.0)
        self.assertTrue(await asyncio.to_thread(self.loopback.closed.wait, 1.0))

        count = len(self.loopback.requests)
        with self.assertRaises(RuntimeError):
            await stdlib_transport().send(
                HttpRequest(url=f"{self.loopback.url}/hang"), controller.signal
            )
        self.assertEqual(len(self.loopback.requests), count)

    async def test_abort_during_connect(self) -> None:
        """FR-LANG43: given a connect, or the start of the request once connected, still under way
        when the signal fires, when the transport posts a request, then the send raises the
        signal's reason at once, and once the worker goes on the transport opens no second
        connection and the server receives no request
        """
        for method in ("connect", "request"):
            with self.subTest(method):
                proceed = threading.Event()
                controller = AbortController()
                reason = RuntimeError("stop")
                with held(proceed, method) as connects:
                    asyncio.get_running_loop().call_later(0.1, controller.abort, reason)
                    started = time.monotonic()
                    with self.assertRaises(RuntimeError) as raised:
                        await stdlib_transport().send(
                            HttpRequest(url=f"{self.loopback.url}/echo", method="POST", body=b"{}"),
                            controller.signal,
                        )
                    self.assertIs(raised.exception, reason)
                    self.assertLess(time.monotonic() - started, 1.0)
                    proceed.set()
                    # The worker thread goes on now; give it the time a request would take.
                    await asyncio.sleep(0.5)
                self.assertEqual((len(connects), self.loopback.requests), (1, []))

    async def test_close_unread(self) -> None:
        """Given a response whose body was never read, when its body is closed, then the
        connection closes, as a refused redirect's must, and is not left to the garbage collector
        (M21 T16, finding F4)
        """
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always", ResourceWarning)
            response = await stdlib_transport().send(
                HttpRequest(url=f"{self.loopback.url}/slow"), AbortController().signal
            )
            self.assertEqual(response.status, 200)
            close = getattr(response.body, "aclose", None)
            assert close is not None
            await close()
            del response
            gc.collect()
        self.assertEqual([str(each.message) for each in caught], [])
        self.assertTrue(await asyncio.to_thread(self.loopback.closed.wait, 1.0))

    async def test_schemes(self) -> None:
        """Given an https URL to the plain HTTP loopback server and an ftp URL, when the transport
        sends each, then the first fails in the TLS handshake and the second is refused before any
        connection
        """
        signal = AbortController().signal
        with self.assertRaises(OSError) as raised:
            await stdlib_transport().send(
                HttpRequest(url=f"https://127.0.0.1:{self.loopback.port}/"), signal
            )
        self.assertIn("SSL", type(raised.exception).__name__)
        with self.assertRaisesRegex(ValueError, "stdlib_transport: unsupported URL scheme ftp"):
            await stdlib_transport().send(HttpRequest(url="ftp://127.0.0.1/"), signal)
        self.assertEqual(self.loopback.denial.attempts, ())

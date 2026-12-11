# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The standard-library `HttpTransport` (ADR 0018, sections 6 and 15, D9).

`http.client` runs in a worker thread (`asyncio.to_thread`) and each chunk of the body comes back
through the event loop as it arrives. An abort shuts the socket down from the loop's side, which
ends the blocking call at once. It is the only module of lugos that opens connections (FR-LANG37
lists it with the test denial and two test helpers). `http_provider` uses it when the
caller passes no transport (D9), and it connects only for a request that one of the caller's
own model calls makes: nothing in lugos sends a request on its own.
"""

import asyncio
import contextlib
import socket
from collections.abc import AsyncGenerator, Callable
from http.client import HTTPConnection, HTTPResponse, HTTPSConnection
from typing import TypeVar
from urllib.parse import urlsplit, urlunsplit

from lugos.core import AbortSignal, HttpRequest, HttpResponse, HttpTransport

_T = TypeVar("_T")
_CHUNK = 65_536


class _Exchange:
    """One connection, and the socket it opened, which an abort shuts down."""

    def __init__(self, connection: HTTPConnection) -> None:
        self.connection = connection
        # Once closed, a send must fail rather than open a new connection behind the abort.
        self.connection.auto_open = 0
        self.socket: socket.socket | None = None
        self.closed = False

    def open(self, request: HttpRequest, target: str) -> HTTPResponse:
        """Connect, send the request and read the response head: run in a worker thread."""
        self.connection.connect()
        self.socket = self.connection.sock
        if self.closed:
            self.close()
            raise ConnectionAbortedError("stdlib_transport: aborted while connecting")
        self.connection.request(request.method, target, request.body or None, dict(request.headers))
        return self.connection.getresponse()

    def close(self) -> None:
        """Shut the socket down, which ends a blocked read or write, then close the connection."""
        self.closed = True
        if self.socket is not None:
            with contextlib.suppress(OSError):
                self.socket.shutdown(socket.SHUT_RDWR)
        self.connection.close()


async def _until_abort(call: Callable[[], _T], signal: AbortSignal, exchange: _Exchange) -> _T:
    """Run `call` in a worker thread; if `signal` fires first, close `exchange` and raise."""
    work = asyncio.ensure_future(asyncio.to_thread(call))
    waiter = asyncio.ensure_future(signal.wait())
    try:
        await asyncio.wait([work, waiter], return_when=asyncio.FIRST_COMPLETED)
    finally:
        waiter.cancel()
        if not work.done():
            exchange.close()
            # The thread ends once the socket is shut down; its outcome is no longer wanted.
            work.add_done_callback(lambda done: done.cancelled() or done.exception())
    if work.done():
        return work.result()
    signal.throw_if_aborted()
    raise AssertionError("unreachable: the signal fired")


async def _chunks(
    exchange: _Exchange, response: HTTPResponse, signal: AbortSignal
) -> AsyncGenerator[bytes]:
    try:
        while chunk := await _until_abort(lambda: response.read1(_CHUNK), signal, exchange):
            yield chunk
    finally:
        exchange.close()


class _Body:
    """The body's chunks; closing it closes the connection, even before any chunk is read."""

    def __init__(self, exchange: _Exchange, chunks: AsyncGenerator[bytes]) -> None:
        self._exchange = exchange
        self._chunks = chunks

    def __aiter__(self) -> "_Body":
        return self

    async def __anext__(self) -> bytes:
        return await anext(self._chunks)

    async def aclose(self) -> None:
        """Close the connection, then the chunks."""
        self._exchange.close()
        await self._chunks.aclose()


class _StdlibTransport:
    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        signal.throw_if_aborted()
        url = urlsplit(request.url)
        if url.scheme not in ("http", "https"):
            raise ValueError(f"stdlib_transport: unsupported URL scheme {url.scheme}")
        kind = HTTPSConnection if url.scheme == "https" else HTTPConnection
        exchange = _Exchange(kind(url.hostname or "", url.port))
        target = urlunsplit(("", "", url.path or "/", url.query, ""))
        try:
            response = await _until_abort(lambda: exchange.open(request, target), signal, exchange)
        except BaseException:
            exchange.close()
            raise
        headers: dict[str, str] = {}
        for name, value in response.getheaders():
            key = name.lower()
            headers[key] = f"{headers[key]}, {value}" if key in headers else value
        body = _Body(exchange, _chunks(exchange, response, signal))
        return HttpResponse(status=response.status, headers=headers, body=body)


def stdlib_transport() -> HttpTransport:
    """Return an `HttpTransport` over the standard library's `http.client`, for http and https.

    The caller constructs it and passes it in. Each `send` opens one connection to the request's
    host. The response's header names are in lower case, and repeated headers are joined with
    `, `. Once the signal fires, the connection is shut down and the send, or the read of the
    body, raises the signal's reason at once. A URL of another scheme raises `ValueError`.
    """
    return _StdlibTransport()

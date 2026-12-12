# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Any `Serve` as an ASGI 3 application, in standard-library asyncio (ADR 0024, section 3).

It imports no network module: the ASGI server owns the connection. ASGI messages are typed as
mappings of `str` to `object`, so that a server's own types, such as Starlette's
`MutableMapping[str, Any]`, fit; each field is narrowed where it is read.
"""

import asyncio
import contextlib
import ipaddress
import math
import re
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping, MutableMapping
from typing import TypeAlias
from urllib.parse import quote

from lugos.core import AbortController, HttpRequest, HttpResponse, LugosConfigError

from .handler import PUMPS, Pumps, drain, refusal
from .options import Serve

Scope: TypeAlias = Mapping[str, object]
Receive: TypeAlias = Callable[[], Awaitable[Mapping[str, object]]]
Send: TypeAlias = Callable[[MutableMapping[str, object]], Awaitable[None]]

AsgiApp: TypeAlias = Callable[
    [
        Mapping[str, object],
        Callable[[], Awaitable[Mapping[str, object]]],
        Callable[[MutableMapping[str, object]], Awaitable[None]],
    ],
    Awaitable[None],
]
"""An ASGI 3 application: `await app(scope, receive, send)`."""


# What a WHATWG URL keeps unencoded in a path, besides ASCII letters, digits and `-._~`.
_PATH_SAFE = "/!$&'()*+,;=:@[]|"

# A name, an IPv4 address or a bracketed IPv6 one, with or without a port. The client writes `Host`
# and it goes into the URL before the path, so nothing that could end the authority is let in.
_AUTHORITY = re.compile(r"(?:[A-Za-z0-9._~%-]+|\[([0-9A-Fa-f:.]+)\])(?::[0-9]*)?")


def _route_path(scope: Scope) -> str:
    """Return the percent-encoded path below `root_path`, as the reference's `Request.url` has it.

    It is `raw_path` when the server gives one, else `path` encoded again, so that the router
    decodes each name once. Servers that keep the mount in `path` or `raw_path` and those that
    strip it both route alike. It starts with `/` even when the client's target does not, so that
    the host before it in the URL always ends there.
    """
    raw = scope.get("raw_path")
    if isinstance(raw, bytes):
        path = quote(raw.split(b"?", 1)[0], safe=_PATH_SAFE + "%")
    else:
        path = quote(str(scope.get("path", "/")), safe=_PATH_SAFE)
    if not path.startswith("/"):
        path = f"/{path}"
    root = quote(str(scope.get("root_path", "")), safe=_PATH_SAFE)
    if root and path.startswith(root) and path[len(root) : len(root) + 1] in ("", "/"):
        return path[len(root) :] or "/"
    return path


def _items(value: object) -> list[object]:
    """Return the items of an ASGI list or tuple; nothing for any other value."""
    items: list[object] = [*value] if isinstance(value, (list, tuple)) else []
    return items


def _headers(scope: Scope) -> dict[str, str]:
    """Return the request headers by lowercased name; repeated ones joined with `, `."""
    headers: dict[str, str] = {}
    for pair in _items(scope.get("headers")):
        if len(fields := _items(pair)) == 2:
            name, value = fields
            if isinstance(name, bytes) and isinstance(value, bytes):
                key = name.decode("latin-1").lower()
                text = value.decode("latin-1")
                headers[key] = f"{headers[key]}, {text}" if key in headers else text
    return headers


def _is_authority(host: str) -> bool:
    found = _AUTHORITY.fullmatch(host)
    if found is None or found[1] is None:
        return found is not None
    try:
        ipaddress.IPv6Address(found[1])
    except ValueError:
        return False
    return True


def _authority(scope: Scope, headers: Mapping[str, str]) -> str:
    """Return the host of the request's URL: the `Host` header, else the server's address.

    One that is no authority is passed over, such as `shop.test/agents/other/runs?` or the path of
    a Unix socket: read as part of the URL, it would choose the route.
    """
    server = _items(scope.get("server"))
    name, port = server if len(server) == 2 else ("", "")
    address = f"[{name}]:{port}" if ":" in str(name) else f"{name}:{port}"
    given = (headers.get("host", ""), address)
    return next((host for host in given if _is_authority(host)), "localhost")


def _request(scope: Scope, body: bytes) -> HttpRequest:
    headers = _headers(scope)
    query = scope.get("query_string", b"")
    tail = f"?{query.decode('latin-1')}" if isinstance(query, bytes) and query else ""
    host = _authority(scope, headers)
    url = f"{scope.get('scheme', 'http')}://{host}{_route_path(scope)}{tail}"
    return HttpRequest(url=url, method=str(scope.get("method", "GET")), headers=headers, body=body)


class _TooLargeError(Exception):
    """The request body is larger than `max_body`."""


def _declared(headers: Mapping[str, str]) -> int:
    """Return the body size `content-length` declares; 0 when it declares none that can be read."""
    length = headers.get("content-length", "")
    try:
        return int(length) if length.isdecimal() else 0
    except ValueError:
        return 0


async def _body(receive: Receive, limit: float) -> bytes | None:
    """Read the request body across `http.request` messages; None when the client left first.

    Raises `_TooLargeError` at the first chunk past `limit` bytes.
    """
    chunks: list[bytes] = []
    size = 0
    while True:
        message = await receive()
        if message.get("type") == "http.disconnect":
            return None
        chunk = message.get("body", b"")
        chunks.append(chunk if isinstance(chunk, bytes) else b"")
        size += len(chunks[-1])
        if size > limit:
            raise _TooLargeError
        if not message.get("more_body", False):
            return b"".join(chunks)


async def _send_start(response: HttpResponse, send: Send) -> None:
    """Send the status and the headers of `response`."""
    headers = [
        (name.lower().encode("latin-1"), value.encode("latin-1"))
        for name, value in response.headers.items()
    ]
    await send({"type": "http.response.start", "status": response.status, "headers": headers})


async def _refuse(send: Send) -> None:
    """Answer 413, leaving the rest of the request body unread."""
    response = refusal(413, "The request body is too large.")
    # A send that fails is a client that left.
    with contextlib.suppress(Exception):
        await _send_start(response, send)
        async for chunk in response.body:
            await send({"type": "http.response.body", "body": chunk, "more_body": False})


async def _lifespan(receive: Receive, send: Send, pumps: Pumps) -> None:
    """Answer lifespan startup and shutdown; there is nothing to start.

    Shutdown completes once every run this application serves has ended, so that a detached
    resumed run is not cut off halfway (services-py-01); the server's own limit, if any, bounds
    the wait. Runs another application of the process serves are not waited for (lugos-4h9).
    """
    while True:
        kind = (await receive()).get("type")
        if kind == "lifespan.shutdown":
            await drain(pumps)
        if kind in ("lifespan.startup", "lifespan.shutdown"):
            await send({"type": f"{kind}.complete"})
        if kind == "lifespan.shutdown":
            return


async def _watch(receive: Receive, gone: asyncio.Event, client: AbortController) -> None:
    """Wait for `http.disconnect`, then fire the run's signal."""
    while (await receive()).get("type") != "http.disconnect":
        pass
    gone.set()
    client.abort()


async def _next(body: AsyncIterator[bytes], gone: asyncio.Event) -> bytes | None:
    """Return the next chunk of `body`, or None at its end or once the client left."""
    step = asyncio.ensure_future(anext(body, None))
    left = asyncio.ensure_future(gone.wait())
    await asyncio.wait((step, left), return_when=asyncio.FIRST_COMPLETED)
    left.cancel()
    if gone.is_set():
        step.cancel()
        await asyncio.wait((step,))
        return None
    return step.result()


def asgi_app(serve: Serve, *, max_body: int | None = None) -> AsgiApp:
    """Return an ASGI 3 application that serves every HTTP request with `serve`.

    It reads the request body across `http.request` messages, routes on the path below
    `root_path` (so that `app.mount("/lugos", asgi_app(router))` works), and streams the response
    with `more_body`. When the client leaves (`http.disconnect`, or a `send` that fails), it fires
    the request's signal and closes the response body, so that a new run stops and a resumed run
    goes on with its frames dropped. It answers lifespan startup and shutdown, and closes a
    websocket; any other scope type gets nothing.

    `max_body` is the largest request body accepted, in bytes: a larger one gets 413 and never
    reaches `serve`. A larger `content-length` is refused before the body is read; otherwise
    reading stops at the first chunk past the limit. Without it lugos sets no limit, and the
    body is buffered whole before any hook runs. Raises `LugosConfigError` unless it is a
    positive integer.
    """
    if max_body is not None and (type(max_body) is not int or max_body < 1):
        raise LugosConfigError("lugos: max_body must be a positive integer.")
    pumps: Pumps = set()

    async def app(scope: Scope, receive: Receive, send: Send) -> None:
        kind = scope.get("type")
        if kind == "lifespan":
            return await _lifespan(receive, send, pumps)
        if kind == "websocket":
            await receive()
            return await send({"type": "websocket.close"})
        if kind != "http":
            return None
        limit = math.inf if max_body is None else max_body
        if _declared(_headers(scope)) > limit:
            return await _refuse(send)
        try:
            body = await _body(receive, limit)
        except _TooLargeError:
            return await _refuse(send)
        if body is None:
            return None
        client = AbortController()
        gone = asyncio.Event()
        watcher = asyncio.ensure_future(_watch(receive, gone, client))
        try:
            own = PUMPS.set(pumps)
            try:
                response = await serve(_request(scope, body), client.signal)
            finally:
                PUMPS.reset(own)
            chunks = response.body
            try:
                await _send_start(response, send)
                while (chunk := await _next(chunks, gone)) is not None:
                    await send({"type": "http.response.body", "body": chunk, "more_body": True})
                if not gone.is_set():
                    await send({"type": "http.response.body", "body": b"", "more_body": False})
            except Exception:
                # A send that fails is a client that left; so is a body that breaks.
                gone.set()
                client.abort()
            finally:
                close = getattr(chunks, "aclose", None)
                if close is not None:
                    with contextlib.suppress(Exception):
                        await close()
        finally:
            watcher.cancel()

    return app

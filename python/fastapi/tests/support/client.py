# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""An HTTP client and a server's lifespan, in process: the application sees plain ASGI 3."""

import asyncio
import contextlib
import json
from collections.abc import AsyncGenerator, Awaitable, Callable, Mapping, MutableMapping
from dataclasses import dataclass, field
from typing import TypeAlias, TypeVar
from urllib.parse import unquote

from fastapi import FastAPI
from lugos.core import JsonValue

Message: TypeAlias = MutableMapping[str, object]


@dataclass(slots=True)
class Exchange:
    """One HTTP exchange: what the application reads, and what it sent so far."""

    incoming: asyncio.Queue[Message] = field(default_factory=lambda: asyncio.Queue())
    sent: list[Message] = field(default_factory=lambda: [])
    read: int = 0
    """How many messages the application took from `receive`."""

    async def receive(self) -> Message:
        """Give the application the next message, waiting for one."""
        message = await self.incoming.get()
        self.read += 1
        return message

    async def send(self, message: Message) -> None:
        """Record what the application sends."""
        self.sent.append(message)

    def leave(self) -> None:
        """Tell the application that the client left."""
        self.incoming.put_nowait({"type": "http.disconnect"})

    @property
    def status(self) -> object:
        """The status sent, or None before it."""
        return self.sent[0]["status"] if self.sent else None

    @property
    def content_type(self) -> str | None:
        """The content type sent, if any."""
        headers = self.sent[0]["headers"]
        assert isinstance(headers, list)
        pairs: list[tuple[bytes, bytes]] = [*headers]
        return dict(pairs).get(b"content-type", b"").decode() or None

    @property
    def text(self) -> str:
        """The body sent so far."""
        chunks = [message.get("body", b"") for message in self.sent[1:]]
        return b"".join(chunk for chunk in chunks if isinstance(chunk, bytes)).decode()

    @property
    def frames(self) -> list[Mapping[str, JsonValue]]:
        """The Server-Sent Events of the body sent so far."""
        return [json.loads(frame[6:]) for frame in self.text.split("\n\n") if frame]

    @property
    def types(self) -> list[JsonValue]:
        """The type of each frame."""
        return [frame["type"] for frame in self.frames]


JSON_POST = {"content-type": "application/json", "accept": "text/event-stream"}


def open_exchange(
    app: FastAPI,
    path: str,
    body: str | bytes = b"",
    *,
    method: str = "POST",
    headers: Mapping[str, str] = JSON_POST,
    root_path: str = "",
    raw_path: bool = True,
    whole: bool = True,
) -> tuple[Exchange, asyncio.Task[None]]:
    """Send a request to `path`, percent-encoded as on the wire; return it while it is served.

    With `raw_path` false the server gives the decoded path only; with `whole` false the body has
    more to come.
    """
    exchange = Exchange()
    data = body.encode() if isinstance(body, str) else body
    exchange.incoming.put_nowait({"type": "http.request", "body": data, "more_body": not whole})
    raw, _, query = path.partition("?")
    scope: Message = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.3"},
        "http_version": "1.1",
        "method": method,
        "scheme": "http",
        "path": unquote(raw),
        "raw_path": raw.encode() if raw_path else None,
        "query_string": query.encode(),
        "root_path": root_path,
        "headers": [(name.encode(), value.encode()) for name, value in headers.items()],
        "server": ("lugos.test", 80),
    }

    async def serve() -> None:
        await app(scope, exchange.receive, exchange.send)

    return exchange, asyncio.ensure_future(serve())


async def request(
    app: FastAPI,
    path: str,
    body: str | bytes = b"",
    *,
    method: str = "POST",
    headers: Mapping[str, str] = JSON_POST,
    root_path: str = "",
    raw_path: bool = True,
) -> Exchange:
    """Send a request and return it once it is answered whole."""
    exchange, served = open_exchange(
        app, path, body, method=method, headers=headers, root_path=root_path, raw_path=raw_path
    )
    await within(served, f"the answer of {method} {path}")
    return exchange


@contextlib.asynccontextmanager
async def running(app: FastAPI) -> AsyncGenerator[Callable[[], asyncio.Task[None]]]:
    """Start the application as a server does; the value asks for its shutdown, once."""
    incoming: asyncio.Queue[Message] = asyncio.Queue()
    sent: asyncio.Queue[Message] = asyncio.Queue()

    async def serve() -> None:
        await app({"type": "lifespan", "asgi": {"version": "3.0"}}, incoming.get, sent.put)

    served = asyncio.ensure_future(serve())
    incoming.put_nowait({"type": "lifespan.startup"})
    started = await within(sent.get(), "the startup")
    assert started["type"] == "lifespan.startup.complete", started

    def stop() -> asyncio.Task[None]:
        incoming.put_nowait({"type": "lifespan.shutdown"})
        return served

    try:
        yield stop
    finally:
        served.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await served


_T = TypeVar("_T")


async def within(awaitable: Awaitable[_T], what: str, seconds: float = 5) -> _T:
    """Await `awaitable`, failing the test when it does not happen within `seconds`."""
    try:
        return await asyncio.wait_for(awaitable, seconds)
    except TimeoutError:
        raise AssertionError(f"{what} did not happen within {seconds} s") from None

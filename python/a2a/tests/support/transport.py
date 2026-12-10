# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The transport every A2A test passes to `connect_a2a`, the reference's `test/support/fetch.ts`.

It records each request, calls a handler in process, honours the request's signal, and refuses
any JSON-RPC method other than `SendMessage`, so that every A2A test enforces ACTS CLIENT-CAP-001.
"""

import asyncio
import json
from collections.abc import Mapping
from dataclasses import dataclass

from lugos.core import AbortSignal, HttpRequest, HttpResponse, JsonValue

from .server import Handler, JsonObject, as_object, header

SEND_MESSAGE = "SendMessage"
"""The only JSON-RPC method lugos sends (ADR 0011, section 11)."""


@dataclass(frozen=True, slots=True, kw_only=True)
class Recorded:
    """One request the client sent, as the test transport received it."""

    request: HttpRequest
    signal: AbortSignal
    url: str
    method: str
    headers: Mapping[str, str]
    body: JsonValue
    """The parsed JSON body of a `POST`, else None."""
    rpc_method: str | None
    params: JsonObject
    """The JSON-RPC `params` of a `POST`, `{}` when absent."""

    def header(self, name: str) -> str | None:
        """Return the value of the header `name`, compared without case."""
        return header(self.headers, name)


async def until_aborted(signal: AbortSignal) -> HttpResponse:
    """Wait for `signal`, then raise its reason."""
    await signal.wait()
    signal.throw_if_aborted()
    raise AssertionError("unreachable")


async def race(answer: "asyncio.Future[HttpResponse]", signal: AbortSignal) -> HttpResponse:
    """Return `answer`'s response, or raise the signal's reason once it fires first."""
    stop = asyncio.ensure_future(until_aborted(signal))
    try:
        done, _ = await asyncio.wait({answer, stop}, return_when=asyncio.FIRST_COMPLETED)
        return (answer if answer in done else stop).result()
    finally:
        for pending in (answer, stop):
            pending.cancel()


class TestTransport:
    """An `HttpTransport` that records each request and answers it with `handler`."""

    def __init__(self, handler: Handler) -> None:
        """Keep the handler."""
        self.handler = handler
        self.requests: list[Recorded] = []
        self.refused: list[str] = []
        """The JSON-RPC methods other than `SendMessage` the client tried to send."""

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Record the request, refuse any method but `SendMessage`, then answer it."""
        body: JsonValue = None
        if request.method == "POST" and request.body:
            body = json.loads(request.body)
        record = as_object(body)
        method = record.get("method")
        rpc_method = method if isinstance(method, str) else None
        self.requests.append(
            Recorded(
                request=request,
                signal=signal,
                url=request.url,
                method=request.method,
                headers=request.headers,
                body=body,
                rpc_method=rpc_method,
                params=as_object(record.get("params")),
            )
        )
        signal.throw_if_aborted()
        if request.method == "POST" and rpc_method != SEND_MESSAGE:
            self.refused.append(rpc_method or "(no method)")
            raise RuntimeError(
                f"the test transport refuses {rpc_method or 'a body without a method'}"
            )
        return await race(asyncio.ensure_future(self.handler(request, signal)), signal)

    def posts(self) -> list[Recorded]:
        """Return the `POST` requests, in order."""
        return [recorded for recorded in self.requests if recorded.method == "POST"]

    def messages(self) -> list[JsonObject]:
        """Return the message of each `SendMessage`, in order."""
        return [
            as_object(recorded.params.get("message"))
            for recorded in self.requests
            if recorded.rpc_method == SEND_MESSAGE
        ]

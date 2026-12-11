# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The request body limit of `asgi_app` (ADR 0024, amendment of 2026-12-12).

An ASGI server may set no limit, and `asgi_app` reads the body before any hook runs, so an
unauthenticated client could make it buffer a body of any size (services-py-02).
"""

import asyncio
from collections.abc import AsyncIterator, Mapping, MutableMapping, Sequence

from lugos.ag_ui import Serve, asgi_app
from lugos.core import AbortSignal, HttpRequest, HttpResponse, LugosConfigError
from lugos.testing import OfflineAsyncTestCase

LIMIT = 10
TOO_LARGE = (413, "The request body is too large.")


async def exchange(
    chunks: Sequence[bytes], max_body: int | None, *lengths: bytes
) -> tuple[tuple[object, str], list[bytes], int]:
    """Post `chunks` under `content-length` headers: the answer, the bodies served, the reads."""
    served: list[bytes] = []
    reads = 0

    async def once(data: bytes) -> AsyncIterator[bytes]:
        yield data

    async def serve(request: HttpRequest, _signal: AbortSignal) -> HttpResponse:
        served.append(request.body or b"")
        return HttpResponse(status=200, headers={}, body=once(b"served"))

    handler: Serve = serve
    incoming = iter(chunks)
    left = len(chunks)

    async def receive() -> Mapping[str, object]:
        nonlocal reads, left
        chunk = next(incoming, None)
        if chunk is None:
            await asyncio.Event().wait()  # the client stays until it has the answer
            raise AssertionError("unreachable")
        reads, left = reads + 1, left - 1
        return {"type": "http.request", "body": chunk, "more_body": left > 0}

    sent: list[MutableMapping[str, object]] = []

    async def send(message: MutableMapping[str, object]) -> None:
        sent.append(message)

    app = asgi_app(handler) if max_body is None else asgi_app(handler, max_body=max_body)
    headers = [(b"content-length", length) for length in lengths]
    await app({"type": "http", "method": "POST", "path": "/", "headers": headers}, receive, send)
    bodies = [message.get("body", b"") for message in sent[1:]]
    text = b"".join(body for body in bodies if isinstance(body, bytes)).decode()
    return (sent[0]["status"], text), served, reads


class MaxBodyTest(OfflineAsyncTestCase):
    """The request body limit of `asgi_app`."""

    async def test_declared(self) -> None:
        """given a content-length above max_body, when asgi_app receives the request, then 413
        with a fixed text, no body read and nothing served
        """
        answer, served, reads = await exchange([b"a" * 11], LIMIT, b"11")
        self.assertEqual((answer, served, reads), (TOO_LARGE, [], 0))

    async def test_counted(self) -> None:
        """given a body past max_body whose content-length is absent, false or not a number, when
        asgi_app receives it, then 413 at the first chunk past the limit, the rest unread
        """
        for lengths in ((), (b"3",), (b"many",), (b"-1",)):
            with self.subTest(lengths=lengths):
                answer, served, reads = await exchange([b"a" * 6] * 4, LIMIT, *lengths)
                self.assertEqual((answer, served, reads), (TOO_LARGE, [], 2))

    async def test_within(self) -> None:
        """given a body of exactly max_body bytes, or any body without max_body, when asgi_app
        receives it, then it is served whole
        """
        for chunks, limit in (([b"a" * 4, b"b" * 6], LIMIT), ([b"a" * 600] * 2, None)):
            with self.subTest(limit=limit):
                body = b"".join(chunks)
                answer, served, _ = await exchange(chunks, limit, str(len(body)).encode())
                self.assertEqual((answer, served), ((200, "served"), [body]))
        # `int()` reads 1_1 as 11: a length that is not digits alone declares nothing.
        self.assertEqual((await exchange([b"a"], LIMIT, b"1_1"))[0], (200, "served"))

    async def test_refused_limit(self) -> None:
        """given a max_body that is not a positive integer, when asgi_app is called, then it
        raises LugosConfigError naming max_body
        """

        async def serve(_request: HttpRequest, _signal: AbortSignal) -> HttpResponse:
            raise AssertionError("never served")

        for value in (0, -1, True):
            with self.subTest(value=value):
                with self.assertRaises(LugosConfigError) as caught:
                    asgi_app(serve, max_body=value)
                self.assertIn("max_body", str(caught.exception))

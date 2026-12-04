# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/testing/test/usage/replay-recorded-http-exchanges.test.ts
"""Task: test code that speaks HTTP offline, by passing it a transport that replays cassettes.

record_replay patches nothing: pass the transport it returns wherever an adapter accepts one.
Recording is in tests/usage/test_record_http_exchanges_without_secrets.py.
"""

import json
from collections.abc import Awaitable, Callable, Sequence
from pathlib import Path

from lugos.core import AbortController, HttpRequest, HttpTransport
from lugos.testing import (
    Cassette,
    CassetteRequest,
    CassetteResponse,
    OfflineAsyncTestCase,
    cassette_to_json,
    record_replay,
)

from ..support.http import NO_HEADERS, CassetteDirs, Service, form, signal, text

URL = "https://api.example.invalid/v1/weather"


class WeatherClient:
    """The code under test: a client that takes its transport, as every lugos adapter does."""

    def __init__(self, transport: HttpTransport) -> None:
        """Keep the transport."""
        self.transport = transport

    async def today(self, city: str) -> tuple[int, str]:
        """Ask for today's weather in `city`; return the status and the text."""
        body = json.dumps({"city": city, "units": "metric"}).encode()
        request = HttpRequest(
            method="POST", url=URL, headers={"content-type": "application/json"}, body=body
        )
        response = await self.transport.send(request, signal())
        return (response.status, await text(response))


async def recorded(
    directory: Path,
    replies: Sequence[str],
    requests: Callable[[HttpTransport], Awaitable[object]],
) -> HttpTransport:
    """Record each request through a stand-in service, then return a replaying transport."""
    service = Service(*((200, NO_HEADERS, reply) for reply in replies))
    await requests(record_replay(directory, "record", transport=service))
    return record_replay(directory, "replay")


class ReplayRecordedHttpExchangesTest(OfflineAsyncTestCase):
    """Replay recorded HTTP exchanges."""

    def setUp(self) -> None:
        """Make temporary cassette folders."""
        super().setUp()
        self.dirs = CassetteDirs()
        self.addCleanup(self.dirs.cleanup)

    async def test_replay(self) -> None:
        """FR-K3: given recordReplay in replay mode, when a request has no matching cassette,
        then it throws, and a matching request returns the recorded response
        """
        directory = self.dirs.new()
        cassette = Cassette(
            request=CassetteRequest(
                method="POST", url=URL, headers={}, body='{"units":"metric","city":"Paris"}'
            ),
            response=CassetteResponse(
                status=201, headers={"content-type": "text/plain"}, body="sunny"
            ),
        )
        (directory / "001-post-v1-weather.json").write_text(json.dumps(cassette_to_json(cassette)))
        client = WeatherClient(record_replay(directory, "replay"))

        # JSON bodies match with their keys sorted, so key order does not matter.
        self.assertEqual(await client.today("Paris"), (201, "sunny"))
        # The error a user meets most: the request changed, so no cassette matches.
        with self.assertRaises(RuntimeError) as raised:
            await client.today("Lyon")
        self.assertEqual(
            str(raised.exception), f"recordReplay: no cassette in {directory} matches POST {URL}"
        )

    async def test_identical_requests(self) -> None:
        """given two recorded identical requests, when they are replayed, then each gets its own
        response in order, and a third is refused
        """

        async def twice(transport: HttpTransport) -> None:
            await WeatherClient(transport).today("Paris")
            await WeatherClient(transport).today("Paris")

        client = WeatherClient(await recorded(self.dirs.new(), ["first", "second"], twice))
        self.assertEqual(await client.today("Paris"), (200, "first"))
        self.assertEqual(await client.today("Paris"), (200, "second"))
        with self.assertRaisesRegex(RuntimeError, "no cassette"):
            await client.today("Paris")

    async def test_method_and_body(self) -> None:
        """given a recorded GET, when a POST or another body is sent to the same URL, then no
        cassette matches; a Request object matches like its parts
        """
        url = "https://api.example.invalid/v1/models"

        async def get_twice(transport: HttpTransport) -> None:
            await transport.send(HttpRequest(url=url), signal())
            await transport.send(HttpRequest(url=url), signal())

        replay = await recorded(self.dirs.new(), ["models", "again"], get_twice)
        with self.assertRaisesRegex(RuntimeError, "no cassette .* POST"):
            await replay.send(HttpRequest(url=url, method="POST"), signal())
        with self.assertRaisesRegex(RuntimeError, "no cassette"):
            await replay.send(HttpRequest(url=url, method="POST", body=b"a"), signal())
        # A request given whole, or by its parts with the method spelled out, matches alike.
        self.assertEqual(await text(await replay.send(HttpRequest(url=url), signal())), "models")
        spelled = HttpRequest(url=url, method="get", headers={}, body=b"")
        self.assertEqual(await text(await replay.send(spelled, signal())), "again")

    async def test_multipart(self) -> None:
        """given a multipart upload, when it is replayed with another boundary, then it matches
        field by field; another file does not match
        """
        url = "https://api.example.invalid/v1/audio/transcriptions"
        audio = bytes(range(256))

        def upload(boundary: str, file: bytes) -> HttpRequest:
            headers, body = form(boundary, [("model", "m")], [("file", "a.wav", "audio/wav", file)])
            return HttpRequest(method="POST", url=url, headers=headers, body=body)

        async def upload_twice(transport: HttpTransport) -> None:
            await transport.send(upload("recorded-boundary", audio), signal())
            await transport.send(upload("recorded-boundary", audio), signal())

        replay = await recorded(self.dirs.new(), ["one", "two"], upload_twice)
        first = await replay.send(upload("first-boundary", audio), signal())
        self.assertEqual(await text(first), "one")
        with self.assertRaisesRegex(RuntimeError, "no cassette"):
            await replay.send(upload("other", audio[1:]), signal())
        second = await replay.send(upload("recorded-boundary", audio), signal())
        self.assertEqual(await text(second), "two")

    async def test_malformed_multipart(self) -> None:
        """given a malformed multipart body, when it is recorded and replayed, then it matches as
        text
        """
        request = HttpRequest(
            method="POST",
            url="https://api.example.invalid/v1/upload",
            headers={"content-type": "multipart/form-data; boundary=b"},
            body=b"--b\r\nno blank line",
        )

        async def once(transport: HttpTransport) -> None:
            await transport.send(request, signal())

        replay = await recorded(self.dirs.new(), ["ok"], once)
        self.assertEqual(await text(await replay.send(request, signal())), "ok")

    async def test_rejections(self) -> None:
        """given a folder that does not exist, a file that is not a cassette, or an aborted signal,
        when a request is replayed, then it rejects
        """
        url = "https://api.example.invalid/v1/chat"
        missing = record_replay(self.dirs.new() / "missing", "replay")
        with self.assertRaisesRegex(RuntimeError, "no cassette"):
            await missing.send(HttpRequest(url=url), signal())

        directory = self.dirs.new()
        malformed = {"multipart": [{"name": "file", "filename": "a.wav", "size": 1}]}
        (directory / "001.json").write_text(
            json.dumps(
                {
                    "request": {"method": "POST", "url": url, "headers": {}, "body": malformed},
                    "response": {"status": 200, "headers": {}, "body": "ok"},
                }
            )
        )
        with self.assertRaisesRegex(RuntimeError, "is not a cassette"):
            await record_replay(directory, "replay").send(
                HttpRequest(url=url, method="POST"), signal()
            )

        # Like a transport, an aborted signal raises its reason, before any exchange.
        for mode in ("replay", "record"):
            with self.subTest(mode):
                controller = AbortController()
                controller.abort()
                service = Service()
                transport = record_replay(self.dirs.new(), mode, transport=service)
                with self.assertRaises(Exception) as raised:
                    await transport.send(HttpRequest(url=url, method="POST"), controller.signal)
                self.assertIs(raised.exception, controller.signal.reason)
                self.assertEqual(service.requests, [])

    async def test_status_and_query(self) -> None:
        """given a recorded 429 with JSON headers at a URL with a query, when it is replayed,
        then the status and headers come back, and another query finds no cassette
        """
        directory = self.dirs.new()
        url = "https://api.example.invalid/v1/items?page=2"
        headers = {"content-type": "application/json", "retry-after": "1"}
        record = record_replay(
            directory, "record", transport=Service((429, headers, '{"error":"slow down"}'))
        )
        await record.send(HttpRequest(url=url), signal())
        replay = record_replay(directory, "replay")

        # The query string is part of the URL a cassette matches.
        with self.assertRaisesRegex(RuntimeError, "no cassette"):
            other = HttpRequest(url="https://api.example.invalid/v1/items?page=3")
            await replay.send(other, signal())
        response = await replay.send(HttpRequest(url=url), signal())
        self.assertEqual(response.status, 429)
        self.assertEqual(response.headers.get("content-type"), "application/json")
        self.assertEqual(response.headers.get("retry-after"), "1")
        self.assertEqual(json.loads(await text(response)), {"error": "slow down"})

    async def test_empty_and_decoded_bodies(self) -> None:
        """given a recorded 204 and a response the service sent compressed, when they are
        replayed, then the 204 has an empty body and the other is the decoded text, with no
        content-encoding left to decode again
        """
        directory = self.dirs.new()
        # The transport has already decoded the body; the header still says gzip.
        service = Service((204, {}, ""), (200, {"content-encoding": "gzip"}, "decoded text"))
        record = record_replay(directory, "record", transport=service)
        deleted_request = HttpRequest(url="https://api.example.invalid/v1/items/1", method="DELETE")
        await record.send(deleted_request, signal())
        await record.send(HttpRequest(url="https://api.example.invalid/v1/items/2"), signal())
        replay = record_replay(directory, "replay")

        deleted = await replay.send(deleted_request, signal())
        self.assertEqual((deleted.status, await text(deleted)), (204, ""))
        read = await replay.send(
            HttpRequest(url="https://api.example.invalid/v1/items/2"), signal()
        )
        self.assertIsNone(read.headers.get("content-encoding"))
        self.assertEqual(await text(read), "decoded text")

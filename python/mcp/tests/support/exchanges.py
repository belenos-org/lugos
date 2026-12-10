# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The shared MCP fixtures, and a transport that replays their exchanges (ADR 0024, section 7).

Each fixture holds every exchange the reference had with the official server SDK: the request
(method, URL, every header by lower-case name in name order, the body as canonical JSON) and the
answer (status, content type, body text). `Replay` answers the requests it receives with those
answers, in order, and records each request in the same form, so that a test compares them.
"""

import asyncio
import json
from collections.abc import AsyncIterator, Sequence
from pathlib import Path

from lugos.core import AbortSignal, HttpRequest, HttpResponse, JsonValue
from lugos.testing import canonical

FIXTURES = Path(__file__).resolve().parents[4] / "conformance" / "fixtures" / "mcp"
SCENARIOS = FIXTURES / "scenarios"


def read_fixture(path: Path) -> dict[str, JsonValue]:
    """Return a fixture file, parsed."""
    value: JsonValue = json.loads(path.read_text(encoding="utf-8"))
    assert isinstance(value, dict)
    return value


def scenario(name: str) -> dict[str, JsonValue]:
    """Return the fixture of the scenario `name`."""
    return read_fixture(SCENARIOS / f"{name}.json")


def request_json(request: HttpRequest) -> dict[str, JsonValue]:
    """Return a request in the fixtures' form: headers by lower-case name, the body canonical."""
    headers: list[JsonValue] = [
        [name, value] for name, value in sorted((k.lower(), v) for k, v in request.headers.items())
    ]
    body = None if request.body == b"" else canonical(json.loads(request.body))
    return {"method": request.method, "url": request.url, "headers": headers, "body": body}


def requests_of(exchanges: JsonValue) -> list[JsonValue]:
    """Return the requests of recorded exchanges, without their answers."""
    assert isinstance(exchanges, list)
    requests: list[JsonValue] = []
    for exchange in exchanges:
        assert isinstance(exchange, dict)
        requests.append(exchange["request"])
    return requests


async def chunks(*parts: bytes) -> AsyncIterator[bytes]:
    """Yield `parts`, one chunk each."""
    for part in parts:
        yield part


class Replay:
    """An `HttpTransport` that answers with recorded exchanges, in the order it is asked.

    A recorded exchange without an answer is a request aborted in flight: it is held until its
    signal fires, then raises the signal's reason, as a transport does. `in_flight` is set while
    such a request is held. A request past the recorded ones is answered 500.
    """

    def __init__(self, exchanges: JsonValue) -> None:
        """Replay `exchanges`, a fixture's list."""
        assert isinstance(exchanges, list)
        self.exchanges: Sequence[JsonValue] = exchanges
        self.sent: list[JsonValue] = []
        self.signals: list[AbortSignal] = []
        self.in_flight = asyncio.Event()

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Record `request` and answer it with the next recorded answer."""
        self.sent.append(request_json(request))
        self.signals.append(signal)
        index = len(self.sent) - 1
        if index >= len(self.exchanges):
            return HttpResponse(status=500, headers={}, body=chunks(b"no recorded exchange"))
        exchange = self.exchanges[index]
        assert isinstance(exchange, dict)
        response = exchange["response"]
        if response is None:
            self.in_flight.set()
            await signal.wait()
            reason = signal.reason
            assert reason is not None
            raise reason
        assert isinstance(response, dict)
        status, content_type, body = response["status"], response["contentType"], response["body"]
        assert isinstance(status, int) and isinstance(body, str)
        headers = {} if content_type is None else {"content-type": str(content_type)}
        return HttpResponse(status=status, headers=headers, body=chunks(body.encode()))

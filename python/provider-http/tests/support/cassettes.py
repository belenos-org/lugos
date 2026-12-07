# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The reference's cassettes, replayed in place, and the helpers the ported tests share.

A cassette folder is read where it is, under `packages/provider-http/test/cassettes/`, never
copied (FR-LANG10).
"""

import json
from collections.abc import AsyncIterable, AsyncIterator, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path

from lugos.core import (
    AbortSignal,
    ErrorPart,
    HttpRequest,
    HttpResponse,
    HttpTransport,
    JsonValue,
    ModelRequest,
    ModelStreamPart,
    SystemMessage,
    TextDeltaPart,
    TextPart,
    UserMessage,
)
from lugos.testing import record_replay

ROOT = Path(__file__).resolve().parents[4]
CASSETTES = ROOT / "typescript" / "packages" / "provider-http" / "test" / "cassettes"
BASE_URL = "https://api.example.invalid/v1"


@dataclass(frozen=True, slots=True, kw_only=True)
class Sent:
    """One request as sent: its URL, its body (JSON, or the raw bytes) and its headers."""

    url: str
    body: JsonValue
    raw: bytes
    headers: Mapping[str, str]

    @property
    def authorization(self) -> str | None:
        """The `authorization` header, if any."""
        return self.headers.get("authorization")


class Recording:
    """An `HttpTransport` over another one that records each request it sends."""

    def __init__(self, inner: HttpTransport) -> None:
        """Wrap `inner`."""
        self.inner = inner
        self.sent: list[Sent] = []

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Record the request, then send it through the inner transport."""
        try:
            body: JsonValue = json.loads(request.body)
        except ValueError:
            body = None
        headers = {name.lower(): value for name, value in request.headers.items()}
        self.sent.append(Sent(url=request.url, body=body, raw=request.body, headers=headers))
        return await self.inner.send(request, signal)


def cassettes(name: str) -> Recording:
    """Return a recording transport over the cassettes of `test/cassettes/<name>`, replayed."""
    return Recording(record_replay(CASSETTES / name, "replay"))


async def body_of(*chunks: bytes) -> AsyncIterator[bytes]:
    """Return a response body yielding each chunk."""
    for chunk in chunks:
        yield chunk


class Answering:
    """An `HttpTransport` answering every request with one fixed response, recording requests."""

    def __init__(self, status: int, body: str, headers: Mapping[str, str] | None = None) -> None:
        """Keep the response."""
        self.status, self.body = status, body
        self.headers = headers or {"content-type": "text/event-stream"}
        self.requests: list[HttpRequest] = []

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Record the request and answer."""
        self.requests.append(request)
        return HttpResponse(
            status=self.status, headers=self.headers, body=body_of(self.body.encode())
        )


async def collect(stream: AsyncIterable[ModelStreamPart]) -> list[ModelStreamPart]:
    """Every part of a stream."""
    return [part async for part in stream]


def text_of(parts: Sequence[ModelStreamPart]) -> str:
    """Return the text of the text-delta parts."""
    return "".join(part.delta for part in parts if isinstance(part, TextDeltaPart))


def error_of(part: ModelStreamPart) -> BaseException:
    """Return the exception an error part carries."""
    assert isinstance(part, ErrorPart), part
    assert isinstance(part.error, BaseException), part.error
    return part.error


def text_request() -> ModelRequest:
    """Return a system instruction and a user text."""
    return ModelRequest(
        messages=(
            SystemMessage(content="You are terse."),
            UserMessage(content=(TextPart(text="Say hello."),)),
        )
    )

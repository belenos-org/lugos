# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The HTTP transport: how a provider sends a request and reads the response (ADR 0018, section 6).

It is the counterpart of the reference's `fetch` option. It lives in the core because both
`lugos.provider_http`, which sends through it, and `lugos.testing`, whose `record_replay` is one,
depend on the core and on nothing else.
"""

from collections.abc import AsyncIterator, Mapping
from dataclasses import dataclass, field
from typing import Protocol

from .abort import AbortSignal


@dataclass(frozen=True, slots=True, kw_only=True)
class HttpRequest:
    """One HTTP request. Header names compare without case; the body is bytes, empty by default."""

    url: str
    method: str = "GET"
    headers: Mapping[str, str] = field(default_factory=dict[str, str])
    body: bytes = b""


@dataclass(frozen=True, slots=True, kw_only=True)
class HttpResponse:
    """One HTTP response: the status, the headers, and the body as it streams in."""

    status: int
    headers: Mapping[str, str]
    body: AsyncIterator[bytes]


class HttpTransport(Protocol):
    """Sends HTTP requests, implemented by an adapter. Nothing else in lugos opens a connection."""

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Send `request`; once `signal` fires, raise its reason, unwrapped."""
        ...

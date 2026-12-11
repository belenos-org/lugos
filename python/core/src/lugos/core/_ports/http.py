# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The HTTP transport: how a provider sends a request and reads the response (ADR 0018, section 6).

It is the counterpart of the reference's `fetch` option. It lives in the core because both
`lugos.provider_http`, which sends through it, and `lugos.testing`, whose `record_replay` is one,
depend on the core and on nothing else.
"""

import re
from collections.abc import AsyncIterator, Mapping
from dataclasses import dataclass, field
from typing import Protocol

from .abort import AbortSignal

# The parts of a request its repr hides, as `lugos.testing`'s cassettes do: a header naming a
# credential, the URL's userinfo and the value of a well-known key parameter of its query.
_SECRET_HEADER = re.compile("authorization|api-key|auth-token|cookie", re.IGNORECASE)
_URL_SECRET = re.compile(
    r"(?ai)^([a-z][a-z\d+.-]*://)[^/?#]*(@)|([?&](?:key|api_key|api-key|access_token|token)=)[^&#]+"
)
_REDACTED = "[REDACTED]"


@dataclass(frozen=True, slots=True, kw_only=True, repr=False)
class HttpRequest:
    """One HTTP request. Header names compare without case; the body is bytes, empty by default.

    Its repr shows secret header values, the URL's userinfo and its key parameters' values as
    `[REDACTED]`; the fields themselves keep what the caller gave.
    """

    url: str
    method: str = "GET"
    headers: Mapping[str, str] = field(default_factory=dict[str, str])
    body: bytes = b""

    def __repr__(self) -> str:
        url = _URL_SECRET.sub(rf"\1\3{_REDACTED}\2", self.url)
        headers = {
            name: _REDACTED if _SECRET_HEADER.search(name) else value
            for name, value in self.headers.items()
        }
        fields = f"url={url!r}, method={self.method!r}, headers={headers!r}, body={self.body!r}"
        return f"HttpRequest({fields})"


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

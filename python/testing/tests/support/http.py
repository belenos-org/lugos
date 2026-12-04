# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""HTTP helpers of the cassette tests: a stand-in service, response bodies and multipart forms."""

import tempfile
from collections.abc import AsyncIterator, Mapping, Sequence
from pathlib import Path

from lugos.core import AbortController, AbortSignal, HttpRequest, HttpResponse

NO_HEADERS: Mapping[str, str] = {}
"""No header."""


def signal() -> AbortSignal:
    """Return a signal that never fires."""
    return AbortController().signal


async def body_of(chunks: bytes) -> AsyncIterator[bytes]:
    """Stream `chunks` at once, as a response body."""
    if chunks:
        yield chunks


async def text(response: HttpResponse) -> str:
    """Return the response's body as text."""
    return b"".join([chunk async for chunk in response.body]).decode()


class Service:
    """A stand-in for the real service: it answers each request with the next reply, in order."""

    def __init__(self, *replies: tuple[int, Mapping[str, str], str]) -> None:
        """Keep the replies, each a status, headers and a body."""
        self.replies = list(replies)
        self.requests: list[HttpRequest] = []

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Record the request and answer with the next reply, or 200 `none`."""
        self.requests.append(request)
        status, headers, body = self.replies.pop(0) if self.replies else (200, NO_HEADERS, "none")
        return HttpResponse(status=status, headers=headers, body=body_of(body.encode()))


def form(
    boundary: str, fields: Sequence[tuple[str, str]], files: Sequence[tuple[str, str, str, bytes]]
) -> tuple[dict[str, str], bytes]:
    """Return a multipart/form-data body's headers and bytes: text fields, then files.

    Each file is its field name, file name, media type and bytes.
    """
    parts = [
        f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode()
        for name, value in fields
    ]
    for name, filename, media_type, content in files:
        head = (
            f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"; '
            f'filename="{filename}"\r\nContent-Type: {media_type}\r\n\r\n'
        )
        parts.append(head.encode() + content + b"\r\n")
    headers = {"content-type": f"multipart/form-data; boundary={boundary}"}
    return headers, b"".join(parts) + f"--{boundary}--\r\n".encode()


class CassetteDirs:
    """Temporary cassette folders, removed by `cleanup`."""

    def __init__(self) -> None:
        """Start with none."""
        self._dirs: list[tempfile.TemporaryDirectory[str]] = []

    def new(self) -> Path:
        """Return a new, empty folder."""
        made = tempfile.TemporaryDirectory(prefix="lugos-cassettes-")
        self._dirs.append(made)
        return Path(made.name)

    def cleanup(self) -> None:
        """Remove every folder made."""
        for made in self._dirs:
            made.cleanup()
        self._dirs.clear()

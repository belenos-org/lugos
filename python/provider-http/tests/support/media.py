# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""An endpoint double for the embedding and transcription tests, and multipart reading."""

import json
import re

from lugos.core import AbortSignal, HttpRequest, HttpResponse, JsonValue

from .cassettes import body_of


class Endpoint:
    """An `HttpTransport` answering every request with one JSON body and status; keeps requests."""

    def __init__(self, answer: JsonValue, status: int = 200) -> None:
        """Keep the answer."""
        self.answer, self.status = answer, status
        self.requests: list[HttpRequest] = []

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Record the request and answer with the JSON body."""
        self.requests.append(request)
        headers = {"content-type": "application/json"}
        body = body_of(json.dumps(self.answer).encode())
        return HttpResponse(status=self.status, headers=headers, body=body)


def header(request: HttpRequest, name: str) -> str | None:
    """Return the value of the header `name`, whatever its case, or None."""
    found = [value for key, value in request.headers.items() if key.lower() == name]
    return found[0] if found else None


def form_parts(request: HttpRequest) -> list[tuple[str, str | None, bytes]]:
    """Return each part of a multipart body: its name, file name (None for a field) and bytes."""
    boundary = re.search(r"boundary=(\S+)", header(request, "content-type") or "")
    assert boundary is not None, request.headers
    delimiter = f"--{boundary.group(1)}".encode()
    parts: list[tuple[str, str | None, bytes]] = []
    for chunk in request.body.split(delimiter)[1:-1]:
        head, _, content = chunk.removeprefix(b"\r\n").partition(b"\r\n\r\n")
        name = re.search(rb'name="([^"]*)"', head)
        filename = re.search(rb'filename="([^"]*)"', head)
        assert name is not None, head
        parts.append(
            (
                name.group(1).decode(),
                filename.group(1).decode() if filename else None,
                content.removesuffix(b"\r\n"),
            )
        )
    return parts

# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""A scripted endpoint for the credential, body and endpoint tests.

It answers each request with a stream of the request's wire format (chat, Open Responses or
Messages), or with the next scripted status, and keeps each request as it was sent.
"""

import json
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass

from lugos.core import AbortSignal, HttpRequest, HttpResponse, JsonValue

from .cassettes import body_of


def stream_of(*events: JsonValue) -> str:
    """Return a server-sent-events body with one event per value (JSON, or text as it is)."""
    return "".join(
        f"data: {event if isinstance(event, str) else json.dumps(event)}\n\n" for event in events
    )


CHAT_STREAM = stream_of(
    {"choices": [{"index": 0, "delta": {"content": "Hi."}, "finish_reason": None}]},
    {"choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]},
    "[DONE]",
)
RESPONSES_STREAM = stream_of(
    {"type": "response.output_text.delta", "output_index": 0, "delta": "Hi."},
    {"type": "response.completed", "response": {"output": []}},
)
MESSAGES_STREAM = stream_of(
    {"type": "message_start", "message": {"usage": {"input_tokens": 3}}},
    {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}},
    {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "Hi."}},
    {"type": "content_block_stop", "index": 0},
    {"type": "message_delta", "delta": {"stop_reason": "end_turn"}, "usage": {"output_tokens": 1}},
    {"type": "message_stop"},
)


def stream_for(url: str) -> str:
    """Return the stream of the wire format a URL names."""
    if "/responses" in url:
        return RESPONSES_STREAM
    return MESSAGES_STREAM if "/messages" in url else CHAT_STREAM


@dataclass(frozen=True, slots=True, kw_only=True)
class Request:
    """One request as sent: its URL, its headers (names in lower case) and its body text."""

    url: str
    headers: Mapping[str, str]
    text: str

    @property
    def body(self) -> JsonValue:
        """The body read as JSON, or None when it is not JSON."""
        try:
            value: JsonValue = json.loads(self.text)
        except ValueError:
            return None
        return value

    def field(self, name: str) -> JsonValue:
        """Return the top-level body field `name`, or None."""
        body = self.body
        return body.get(name) if isinstance(body, dict) else None


class Endpoint:
    """An `HttpTransport` answering from a script of statuses, then with a stream of the format."""

    def __init__(
        self,
        statuses: Iterable[int] = (),
        answer: Callable[[HttpRequest], str] | None = None,
    ) -> None:
        """Keep the statuses; `answer` chooses a 2xx body, by default the format's stream."""
        self.statuses = list(statuses)
        self.answer = answer
        self.sent: list[Request] = []

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Record the request and answer it."""
        headers = {name.lower(): value for name, value in request.headers.items()}
        text = request.body.decode()
        self.sent.append(Request(url=request.url, headers=headers, text=text))
        status = self.statuses.pop(0) if self.statuses else 200
        if status != 200:
            return HttpResponse(status=status, headers={}, body=body_of(b"{}"))
        body = self.answer(request) if self.answer else stream_for(request.url)
        headers = {"content-type": "text/event-stream"}
        return HttpResponse(status=200, headers=headers, body=body_of(body.encode()))

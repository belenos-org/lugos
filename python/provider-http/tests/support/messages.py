# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Helpers of the Messages tests: streamed events as a response body, and what was sent."""

import json
from collections.abc import Sequence

from lugos.core import AbortSignal, HttpRequest, HttpResponse, JsonValue

from .cassettes import Recording, body_of

JsonObject = dict[str, JsonValue]


def sse(events: Sequence[JsonValue]) -> str:
    """Return each event as one server-sent `data` field."""
    return "".join(f"data: {json.dumps(event)}\n\n" for event in events)


def start(usage: JsonValue) -> JsonValue:
    """Return a `message_start` event reporting `usage`."""
    message: JsonObject = {"id": "msg_1", "role": "assistant", "content": [], "usage": usage}
    return {"type": "message_start", "message": message}


def block(index: int, content_block: JsonValue, *deltas: JsonValue) -> list[JsonValue]:
    """Return the events of one content block: its start, each delta and its stop."""
    return [
        {"type": "content_block_start", "index": index, "content_block": content_block},
        *({"type": "content_block_delta", "index": index, "delta": delta} for delta in deltas),
        {"type": "content_block_stop", "index": index},
    ]


def stop(stop_reason: str, output_tokens: int = 1) -> list[JsonValue]:
    """Return the closing events: a `message_delta` with the stop reason, then `message_stop`."""
    return [
        {
            "type": "message_delta",
            "delta": {"stop_reason": stop_reason},
            "usage": {"output_tokens": output_tokens},
        },
        {"type": "message_stop"},
    ]


class Streaming:
    """An `HttpTransport` answering each request with the next scripted event stream.

    The last stream is served again once the others are spent.
    """

    def __init__(self, *streams: str) -> None:
        """Keep the streams."""
        self.streams = list(streams)

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Answer with the next stream."""
        stream = self.streams.pop(0) if len(self.streams) > 1 else self.streams[0]
        headers = {"content-type": "text/event-stream"}
        return HttpResponse(status=200, headers=headers, body=body_of(stream.encode()))


def streaming(*streams: str) -> Recording:
    """Return a recording transport over scripted event streams."""
    return Recording(Streaming(*streams))


def body(sent: Recording, index: int = 0) -> JsonObject:
    """Return the JSON body of the request at `index`."""
    value = sent.sent[index].body
    assert isinstance(value, dict), value
    return value

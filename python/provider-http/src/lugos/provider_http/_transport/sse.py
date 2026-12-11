# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""A server-sent-events parser, by the WHATWG HTML rules (ADR 0018, section 6).

It stands in for the reference's `eventsource-parser`: the response body is fed as it arrives, in
chunks cut anywhere, and the parser returns the events each chunk completes. A last event with no
blank line after it is never dispatched, as the rules say.
"""

import codecs
import re
from collections.abc import AsyncGenerator, AsyncIterator, Callable
from dataclasses import dataclass
from typing import Protocol

from lugos.core import AbortSignal, ErrorPart, ModelStreamPart

from .._mapping.errors import ProviderError
from .credentials import ModelBody
from .http import Failure, TimedOut, Transport, ms_text, post, timed_out, within

_LINE_END = re.compile(r"\r\n|\r|\n")


@dataclass(frozen=True, slots=True, kw_only=True)
class SseEvent:
    """One dispatched event: its data, its type (`message` by default) and the last event id."""

    data: str
    type: str = "message"
    last_event_id: str = ""


class SseParser:
    """Reads an event stream fed in chunks; `retry` is the last valid reconnection time, in ms."""

    def __init__(self) -> None:
        """Start before the first byte of a stream."""
        self.retry: int | None = None
        self.last_event_id = ""
        self._decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
        self._pending = ""
        self._started = False
        self._after_cr = False
        self._data: list[str] = []
        self._type = ""

    def feed(self, chunk: bytes) -> list[SseEvent]:
        """Read `chunk` and return the events it completes, in order."""
        text = self._decoder.decode(chunk)
        if not self._started and text:
            self._started = True
            text = text.removeprefix("﻿")
        if self._after_cr and text:
            # A CR ended the last chunk: an LF right after it ends the same line.
            self._after_cr = False
            text = text.removeprefix("\n")
        *lines, self._pending = _LINE_END.split(self._pending + text)
        self._after_cr = self._after_cr or text.endswith("\r")
        events = [self._line(line) for line in lines]
        return [event for event in events if event is not None]

    def _line(self, line: str) -> SseEvent | None:
        if line == "":
            data, self._data = self._data, []
            kind, self._type = self._type, ""
            if not data:
                return None
            joined = "\n".join(data)
            return SseEvent(data=joined, type=kind or "message", last_event_id=self.last_event_id)
        field, colon, value = line.partition(":")
        if colon and value.startswith(" "):
            value = value[1:]
        if field == "data":
            self._data.append(value)
        elif field == "event":
            self._type = value
        elif field == "id" and "\0" not in value:
            self.last_event_id = value
        elif field == "retry" and value.isascii() and value.isdigit():
            self.retry = int(value)
        return None


async def _events(
    body: AsyncIterator[bytes], transport: Transport, signal: AbortSignal
) -> AsyncGenerator[str, None]:
    """Return the `data` field of each server-sent event of `body`, in order.

    With `idle_timeout_ms`, a read that waits longer raises a retryable ProviderError of status 0.
    """
    parser = SseParser()
    idle = transport.idle_timeout_ms
    while True:
        try:
            chunk = await within(transport, idle, signal, lambda _: anext(body))
        except StopAsyncIteration:
            return
        if isinstance(chunk, TimedOut):
            raise timed_out(f"no data for {ms_text(idle or 0)} ms")
        for event in parser.feed(chunk):
            yield event.data


class EventFold(Protocol):
    """A wire format's reading of one stream: a fold over each event's `data` field."""

    def read(self, data: str, status: int) -> list[ModelStreamPart]:
        """Fold one `data` field; `status` is the HTTP status of the response being read."""
        ...

    @property
    def finished(self) -> bool:
        """Whether the stream has said all it will: the rest of the body is not read."""
        ...

    def end(self) -> list[ModelStreamPart]:
        """Return the parts that close the stream, `finish` last."""
        ...


async def stream_parts(
    transport: Transport,
    path: str,
    body: Callable[[], ModelBody],
    signal: AbortSignal,
    fold: EventFold,
) -> AsyncIterator[ModelStreamPart]:
    """Map the body with `body()`, post it to `path` and yield the folded parts.

    A body the wire format cannot carry (a `ProviderError` raised by the mapping, not sent and not
    charged), a failed post, a body that cannot be read and an `error` part each end the stream
    with one `error` part. Once `signal` fires, iteration raises its reason and yields nothing
    more; it is checked before posting.
    """
    signal.throw_if_aborted()
    try:
        mapped = body()
    except ProviderError as error:
        yield ErrorPart(error=error, request_sent=False)
        return
    response = await post(transport, path, mapped, "text/event-stream", signal)
    if isinstance(response, Failure):
        yield ErrorPart(error=response.failure, request_sent=response.request_sent)
        return
    events = _events(response.body, transport, signal)
    try:
        async for data in events:
            for part in fold.read(data, response.status):
                signal.throw_if_aborted()
                yield part
                if isinstance(part, ErrorPart):
                    return
            if fold.finished:
                break
    except Exception as cause:
        signal.throw_if_aborted()
        if isinstance(cause, ProviderError):
            yield ErrorPart(error=cause)
            return
        error = ProviderError(status=0, message=str(cause))
        error.__cause__ = cause
        yield ErrorPart(error=error)
        return
    finally:
        await events.aclose()
        close = getattr(response.body, "aclose", None)
        if close is not None:
            await close()
    for part in fold.end():
        signal.throw_if_aborted()
        yield part

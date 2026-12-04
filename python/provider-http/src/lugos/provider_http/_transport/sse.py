# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""A server-sent-events parser, by the WHATWG HTML rules (ADR 0018, section 6).

It stands in for the reference's `eventsource-parser`: the response body is fed as it arrives, in
chunks cut anywhere, and the parser returns the events each chunk completes. A last event with no
blank line after it is never dispatched, as the rules say.
"""

import codecs
import re
from dataclasses import dataclass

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

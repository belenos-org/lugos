# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The server-sent-events parser, against the WHATWG HTML parsing rules (FR-LANG45).

The expected events come from the WHATWG HTML standard, section "Server-sent events",
"Interpreting an event stream" and its examples, not from the parser.
"""

from collections.abc import Sequence

from lugos.provider_http._transport.sse import SseEvent, SseParser
from lugos.testing import OfflineTestCase


def parse(*chunks: bytes) -> list[SseEvent]:
    """Feed each chunk to one parser and return every event it dispatched, in order."""
    parser = SseParser()
    return [event for chunk in chunks for event in parser.feed(chunk)]


def data(events: Sequence[SseEvent]) -> list[str]:
    """Return the data of each event."""
    return [event.data for event in events]


class SseParserTest(OfflineTestCase):
    """The WHATWG parsing cases, each fed whole and split at every byte."""

    def test_whatwg_cases(self) -> None:
        """FR-LANG45: given the WHATWG server-sent-events parsing cases (fields, comments, data
        across lines, CR, LF and CRLF line ends, a BOM, a final event without a blank line, retry
        and id), when each is parsed, then each gives the expected events
        """
        cases: list[tuple[str, bytes, list[SseEvent]]] = [
            (
                "fields",
                b"event: add\ndata: 73857293\nid: 7\n\n",
                [SseEvent(type="add", data="73857293", last_event_id="7")],
            ),
            (
                "an event type lasts one event; an unknown field is ignored",
                b"event: add\nfoo: bar\ndata: a\n\ndata: b\n\n",
                [SseEvent(type="add", data="a"), SseEvent(data="b")],
            ),
            (
                "comments",
                b": keep-alive\n\ndata: a\n:note\ndata: b\n\n",
                [SseEvent(data="a\nb")],
            ),
            (
                "data across lines (the standard's stock example)",
                b"data: YHOO\ndata: +2\ndata: 10\n\n",
                [SseEvent(data="YHOO\n+2\n10")],
            ),
            (
                "empty data fields, and a field with no colon (the standard's example)",
                b"data\n\ndata\ndata\n\ndata:",
                [SseEvent(data=""), SseEvent(data="\n")],
            ),
            (
                "one leading space is removed, no more (the standard's example)",
                b"data:test\n\ndata: test\n\ndata:  test\n\n",
                [SseEvent(data="test"), SseEvent(data="test"), SseEvent(data=" test")],
            ),
            (
                "CR line ends",
                b"data: a\rdata: b\r\rdata: c\r\r",
                [SseEvent(data="a\nb"), SseEvent(data="c")],
            ),
            ("LF line ends", b"data: a\ndata: b\n\n", [SseEvent(data="a\nb")]),
            (
                "CRLF line ends",
                b"data: a\r\ndata: b\r\n\r\ndata: c\r\n\r\n",
                [SseEvent(data="a\nb"), SseEvent(data="c")],
            ),
            (
                "mixed line ends",
                b"data: a\r\ndata: b\rdata: c\n\r\n",
                [SseEvent(data="a\nb\nc")],
            ),
            ("a leading BOM is skipped", b"\xef\xbb\xbfdata: a\n\n", [SseEvent(data="a")]),
            (
                "only the first BOM is skipped: a second one starts an unknown field",
                b"\xef\xbb\xbf\xef\xbb\xbfdata: a\n\ndata: b\n\n",
                [SseEvent(data="b")],
            ),
            (
                "a final event without a blank line is discarded",
                b"data: a\n\ndata: last\n",
                [SseEvent(data="a")],
            ),
            (
                "the last event id lasts until changed; id with no value resets it",
                b"id: 1\ndata: a\n\ndata: b\n\nid\ndata: c\n\n",
                [
                    SseEvent(data="a", last_event_id="1"),
                    SseEvent(data="b", last_event_id="1"),
                    SseEvent(data="c"),
                ],
            ),
            (
                "an id holding NUL is ignored",
                b"id: 1\ndata: a\n\nid: 2\x003\ndata: b\n\n",
                [SseEvent(data="a", last_event_id="1"), SseEvent(data="b", last_event_id="1")],
            ),
            (
                "multi-byte UTF-8 text",
                "data: été ✓\n\n".encode(),
                [SseEvent(data="été ✓")],
            ),
        ]
        for name, stream, expected in cases:
            with self.subTest(name):
                self.assertEqual(parse(stream), expected)
                split = [stream[at : at + 1] for at in range(len(stream))]
                self.assertEqual(parse(*split), expected, "fed one byte at a time")

    def test_retry(self) -> None:
        """FR-LANG45: given retry fields, when they are parsed, then a value of ASCII digits sets
        the reconnection time and any other value is ignored, and no event is dispatched
        """
        parser = SseParser()
        self.assertIsNone(parser.retry)
        self.assertEqual(parser.feed(b"retry: 3000\n\n"), [])
        self.assertEqual(parser.retry, 3000)
        for ignored in (b"retry: 3s\n", b"retry: -1\n", b"retry: 1.5\n"):
            parser.feed(ignored)
            self.assertEqual(parser.retry, 3000, ignored)
        parser.feed(b"retry:20\n")
        self.assertEqual(parser.retry, 20)

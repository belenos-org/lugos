# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/elysia/test/unit/resume.test.ts
"""Internal tests of two invariants no public seam shows.

The request rebuilt from a pending record keeps its tool call's input as JSON text, although the
AG-UI interrupt drops it; and ISO 8601 times computed by hand, without the ambient clock, equal
what `toISOString` writes from year 0 to 9999. The expected times come from `datetime`, which
starts at year 1: a time of year 0 is moved 400 years on (one Gregorian cycle, 146097 days), and
its year moved back.
"""

from dataclasses import replace
from datetime import UTC, datetime, timedelta

from lugos.ag_ui._domain.resume import iso_time, request_of
from lugos.core import ApprovalRecord, ApprovalRequest, ToolCall
from lugos.testing import OfflineTestCase, seeded_random

EPOCH = datetime(1970, 1, 1, tzinfo=UTC)
YEAR_ONE = (datetime(1, 1, 1, tzinfo=UTC) - EPOCH) // timedelta(milliseconds=1)
CYCLE_DAYS = 146_097


def _record(**fields: object) -> ApprovalRecord:
    base = ApprovalRecord(
        request_id="q1",
        run_id="run-1",
        assignees=("editor",),
        created_at=0,
        expires_at=10,
        status="pending",
        version=0,
    )
    return replace(base, **fields)


def _utc(
    year: int, month: int, day: int, hour: int = 0, minute: int = 0, second: int = 0, ms: int = 0
) -> int:
    """`Date.UTC` with a month counted from 1: milliseconds since the epoch."""
    when = datetime(year, month, day, hour, minute, second, ms * 1000, tzinfo=UTC)
    return (when - EPOCH) // timedelta(milliseconds=1)


def _to_iso_string(ms: int) -> str:
    """Return what `new Date(ms).toISOString()` writes, from `datetime`, for years 0 to 9999."""
    shifted = ms < YEAR_ONE
    when = EPOCH + timedelta(milliseconds=ms, days=CYCLE_DAYS if shifted else 0)
    year = when.year - (400 if shifted else 0)
    return (
        f"{year:04}-{when.month:02}-{when.day:02}T{when.hour:02}:{when.minute:02}:"
        f"{when.second:02}.{when.microsecond // 1000:03}Z"
    )


class RequestOfTest(OfflineTestCase):
    """request_of rebuilds the request a pending record was recorded from."""

    def test_request_of(self) -> None:
        """rebuilds a tool request with its call and effect, and a middleware request without"""
        tool = _record(
            call_id="call-1",
            tool_name="publish",
            input={"text": "draft"},
            effect="write",
            request_reason="publish needs approval",
        )
        self.assertEqual(
            request_of(tool),
            ApprovalRequest(
                request_id="q1",
                reason="publish needs approval",
                call=ToolCall(call_id="call-1", name="publish", input='{"text":"draft"}'),
                effect="write",
            ),
        )
        self.assertEqual(request_of(_record()), ApprovalRequest(request_id="q1", reason=""))


class IsoTimeTest(OfflineTestCase):
    """iso_time writes what toISOString writes."""

    def test_iso_time(self) -> None:
        """writes what toISOString writes, on edge dates and seeded ones from year 0 to 9999"""
        edges = [
            0,
            -1,
            _utc(2000, 2, 29, 23, 59, 59, 999),
            _utc(1900, 3, 1),
            _utc(2100, 2, 28, 12),
            _utc(2200, 1, 1),
            253_402_300_799_999,
            -62_167_219_200_000,
        ]
        random = seeded_random(6)
        drawn = [random.int(-62_167_219_200_000, 253_402_300_799_999) for _ in range(500)]
        # The edges as the reference's literals write them.
        self.assertEqual(
            [_to_iso_string(ms) for ms in edges],
            [
                "1970-01-01T00:00:00.000Z",
                "1969-12-31T23:59:59.999Z",
                "2000-02-29T23:59:59.999Z",
                "1900-03-01T00:00:00.000Z",
                "2100-02-28T12:00:00.000Z",
                "2200-01-01T00:00:00.000Z",
                "9999-12-31T23:59:59.999Z",
                "0000-01-01T00:00:00.000Z",
            ],
        )
        for ms in [*edges, *drawn]:
            self.assertEqual(iso_time(ms), _to_iso_string(ms), ms)

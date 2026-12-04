# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The JSON converters of lugos.core against the reference's wire fixtures (ADR 0018, section 3)."""

import json
from pathlib import Path

from lugos.core import (
    UNSET,
    JsonValue,
    LugosError,
    RunFinished,
    event_from_json,
    event_to_json,
    stream_part_from_json,
    stream_part_to_json,
    usage_from_json,
    usage_to_json,
)
from lugos.testing import OfflineTestCase

WIRE = Path(__file__).resolve().parents[4] / "conformance" / "fixtures" / "wire"

# The event types and stream parts lugos.core converts so far; T6a adds the others.
EVENT_TYPES = {"run.started", "step.started", "text.delta", "usage", "run.finished"}
PART_TYPES = {"text-delta", "finish"}


def cases(name: str) -> list[tuple[str, JsonValue]]:
    """Return the cases of one wire fixture, each value parsed from its canonical text."""
    fixture = json.loads((WIRE / f"{name}.json").read_text("utf-8"))
    return [(case["name"], json.loads(case["json"])) for case in fixture["cases"]]


def text(value: JsonValue) -> str:
    """Return a deterministic text of a value that tells `true` from `1` and `1.0` from `1`."""
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


def tag(value: JsonValue) -> JsonValue:
    """Return the `type` of a JSON object."""
    return value.get("type") if isinstance(value, dict) else None


class WireTest(OfflineTestCase):
    """Each wire case parses into its type and writes back unchanged."""

    def test_round_trips(self) -> None:
        """FR-LANG8: given the wire cases of the events run.started to run.finished that the text
        run needs, of Usage and of the text-delta and finish stream parts, when each is parsed with
        from_json and written back with to_json, then its JSON is unchanged, absent, null and
        present run.finished outputs stay distinct, and an event of unknown type raises LugosError
        wire_invalid (divergence D-2)
        """
        events = [case for case in cases("agent-event") if tag(case[1]) in EVENT_TYPES]
        parts = [case for case in cases("model-stream-part") if tag(case[1]) in PART_TYPES]
        usages = cases("usage")
        self.assertEqual((len(events), len(parts), len(usages)), (8, 3, 3))
        for name, value in events:
            with self.subTest(f"event {name}"):
                self.assertEqual(text(event_to_json(event_from_json(value))), text(value))
        for name, value in parts:
            with self.subTest(f"part {name}"):
                written = stream_part_to_json(stream_part_from_json(value))
                self.assertEqual(text(written), text(value))
        for name, value in usages:
            with self.subTest(f"usage {name}"):
                self.assertEqual(text(usage_to_json(usage_from_json(value))), text(value))

        outputs = {name: event_from_json(value) for name, value in events}
        self.assertEqual(
            [outputs[f"run.finished.output: {kind}"] for kind in ("present", "null", "absent")],
            [
                RunFinished(stop_reason="end", output="Shipped, arriving Thursday."),
                RunFinished(stop_reason="end", output=None),
                RunFinished(stop_reason="interrupted", output=UNSET),
            ],
        )
        # JSON does not tell 1.0 from 1: an integral float reads as an integer.
        self.assertEqual(
            event_to_json(event_from_json({"type": "step.started", "step": 1.0})),
            {
                "type": "step.started",
                "step": 1,
            },
        )
        unknown: JsonValue = {"type": "run.paused", "runId": "id-1"}
        with self.assertRaises(LugosError) as raised:
            event_from_json(unknown)
        self.assertEqual(raised.exception.code, "wire_invalid")

    def test_malformed_values_raise(self) -> None:
        """A value of the wrong shape raises LugosError wire_invalid (divergence D-2)."""
        malformed: list[JsonValue] = [
            "run.started",
            {"type": "run.started", "runId": 1, "agent": "a"},
            {"type": "step.started", "step": "1"},
            {"type": "usage", "usage": {"inputTokens": 1}},
            {"type": "run.finished", "stopReason": "later"},
        ]
        for value in malformed:
            with self.subTest(text(value)):
                with self.assertRaises(LugosError) as raised:
                    event_from_json(value)
                self.assertEqual(raised.exception.code, "wire_invalid")
        with self.assertRaises(LugosError):
            stream_part_from_json({"type": "finish", "finishReason": {"unified": "done"}})
        with self.assertRaises(LugosError):
            stream_part_from_json({"type": "tool-call"})

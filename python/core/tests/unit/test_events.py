# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The events of lugos.core as Python data: frozen dataclasses matched with `match`."""

import dataclasses
import json
from pathlib import Path
from typing import get_args

from lugos.core import (
    AgentEvent,
    DecisionMade,
    Interrupted,
    ObjectDelta,
    RunFailed,
    RunFinished,
    RunStarted,
    StepStarted,
    TextDelta,
    ToolCalled,
    ToolResultReported,
    UsageReported,
    event_from_json,
    result_from_events,
    result_to_json,
)
from lugos.testing import OfflineTestCase

WIRE = Path(__file__).resolve().parents[4] / "conformance" / "fixtures" / "wire"


def tag(event: AgentEvent) -> str:
    """Return the `type` of an event by matching its class, as a consumer of a run does."""
    match event:
        case RunStarted():
            return "run.started"
        case StepStarted():
            return "step.started"
        case TextDelta():
            return "text.delta"
        case ObjectDelta():
            return "object.delta"
        case ToolCalled():
            return "tool.call"
        case ToolResultReported():
            return "tool.result"
        case DecisionMade():
            return "decision"
        case Interrupted():
            return "interrupt"
        case UsageReported():
            return "usage"
        case RunFinished():
            return "run.finished"
        case RunFailed():
            return "run.error"


class EventDataTest(OfflineTestCase):
    """Every `AgentEvent` variant is immutable data with one class per `type`."""

    def test_frozen_and_matched(self) -> None:
        """FR-LANG18: given one AgentEvent of each type read from the reference's wire cases, when
        a field is assigned and when each is matched with match, then the assignment raises
        FrozenInstanceError and each event reaches the case of its own type
        """
        cases = json.loads((WIRE / "agent-event.json").read_text("utf-8"))["cases"]
        events: dict[str, AgentEvent] = {}
        for case in cases:
            value = json.loads(case["json"])
            events.setdefault(value["type"], event_from_json(value))
        self.assertEqual(len(events), len(get_args(AgentEvent)))
        for kind, event in events.items():
            with self.subTest(kind):
                self.assertEqual(tag(event), kind)
                first = dataclasses.fields(event)[0].name
                with self.assertRaises(dataclasses.FrozenInstanceError):
                    setattr(event, first, None)
                self.assertFalse(hasattr(event, "__dict__"))

    def test_result_folds_errors_and_interrupts(self) -> None:
        """A run's result takes its error from run.error and its state from interrupt."""
        cases = json.loads((WIRE / "agent-event.json").read_text("utf-8"))["cases"]
        by_name = {case["name"]: json.loads(case["json"]) for case in cases}
        failed = result_from_events(
            [event_from_json(by_name["usage"]), event_from_json(by_name["run.error"])]
        )
        self.assertEqual(
            result_to_json(failed),
            {
                "usage": {"inputTokens": 40, "outputTokens": 9},
                "error": {"message": "upstream unavailable", "name": "Error"},
            },
        )
        interrupt = by_name["interrupt"]
        interrupted = result_from_events(
            [event_from_json(interrupt), event_from_json(by_name["run.finished.output: absent"])]
        )
        self.assertEqual(
            result_to_json(interrupted),
            {
                "usage": {"inputTokens": 0, "outputTokens": 0},
                "stopReason": "interrupted",
                "state": interrupt["state"],
            },
        )

# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The shared AG-UI fixtures (ADR 0024, section 7; FR-PRO7), replayed through Python.

`conformance/fixtures/ag-ui/events.json` holds every run of the event fixtures with the frames the
reference's `aguiEvents` maps it to; `handler.json` the reference's `aguiHandler` answers over
scripted agents; `conformance/ag-ui/null-omission.json` the official AG-UI fixture of fields a
producer leaves out rather than writing `null`.
"""

import dataclasses
import json
import re
from collections.abc import Mapping
from typing import Never

from lugos.ag_ui import (
    ActivitySnapshotEvent,
    AguiEvent,
    AguiInterrupt,
    CustomEvent,
    RunErrorEvent,
    RunFinishedEvent,
    RunFinishedOutcome,
    RunStartedEvent,
    StepFinishedEvent,
    StepStartedEvent,
    TextMessageContentEvent,
    TextMessageEndEvent,
    TextMessageStartEvent,
    TokenUsage,
    ToolCallArgsEvent,
    ToolCallEndEvent,
    ToolCallResultEvent,
    ToolCallStartEvent,
    agui_event_to_json,
    agui_events,
)
from lugos.core import UNSET, JsonValue, event_from_json, json_text
from lugos.testing import OfflineAsyncTestCase, OfflineTestCase, canonical

from ..support.exchanges import answered_json, serve_exchange
from ..support.fixtures import FIXTURES, NULL_OMISSION, as_list, as_object, as_str, read_json

FRAME = re.compile(r"data: [^\n]+\n\n")

CLASSES: Mapping[str, type[AguiEvent]] = {
    cls.TYPE: cls
    for cls in (
        RunStartedEvent,
        RunFinishedEvent,
        RunErrorEvent,
        StepStartedEvent,
        StepFinishedEvent,
        TextMessageStartEvent,
        TextMessageContentEvent,
        TextMessageEndEvent,
        ToolCallStartEvent,
        ToolCallArgsEvent,
        ToolCallEndEvent,
        ToolCallResultEvent,
        CustomEvent,
        ActivitySnapshotEvent,
    )
}


def _snake(key: str) -> str:
    return re.sub(r"[A-Z]", lambda found: "_" + found[0].lower(), key)


def _build(
    cls: type[Never] | type[object], data: Mapping[str, JsonValue], explicit: bool
) -> object:
    """Build a value of `cls` from its JSON form: nested values too, every other key as is.

    With `explicit`, every optional field the data leaves out is given as None, the way a
    producer that names all its fields does. A key given null is not set when `cls` does not
    model it or tells its absence (`UNSET`) from null, as `agui_events` leaves `result` unset for
    a null output (ADR 0026, section 8). Raises KeyError for any other key `cls` does not model.
    """
    if not dataclasses.is_dataclass(cls):
        raise TypeError(cls)
    fields = {field.name: field for field in dataclasses.fields(cls)}
    given: dict[str, object] = {}
    for key, value in data.items():
        if key == "type" and "type" not in fields:
            continue
        name = _snake(key)
        if value is None and (name not in fields or fields[name].default is UNSET):
            continue
        if name not in fields:
            raise KeyError(key)
        if name == "outcome" and value is not None:
            given[name] = _build(RunFinishedOutcome, as_object(value), explicit)
        elif name == "interrupts" and value is not None:
            given[name] = tuple(
                _build(AguiInterrupt, as_object(item), explicit) for item in as_list(value)
            )
        elif name == "usage" and value is not None:
            given[name] = tuple(
                _build(TokenUsage, as_object(item), explicit) for item in as_list(value)
            )
        else:
            given[name] = value
    if explicit:
        for name, field in fields.items():
            if name not in given and field.default is None:
                given[name] = None
    return cls(**given)


def _canonical(frames: list[str]) -> list[str]:
    """Return the canonical JSON of each frame's event: the comparison across languages."""
    return [canonical(json.loads(frame.removeprefix("data: "))) for frame in frames]


class EventFixturesTest(OfflineTestCase):
    """agui_events maps every run of the event fixtures to the reference's frames."""

    def test_events(self) -> None:
        """FR-PRO7: given every run of the event fixtures and its recorded interrupts, when
        agui_events maps it for the client's ids, then each frame is data: <json> and a blank
        line, and the frames equal the reference's as canonical JSON, in order
        """
        fixture = read_json(FIXTURES / "events.json")
        cases = as_list(fixture["cases"])
        self.assertEqual(len(cases), 46)
        for case in map(as_object, cases):
            name = f"{as_str(case['source'])}#{case['run']}"
            events = [event_from_json(event) for event in as_list(case["events"])]
            recorded = as_object(case.get("interrupts", {}))
            mapped = agui_events(
                events=events,
                thread_id=as_str(fixture["threadId"]),
                run_id=as_str(fixture["runId"]),
                interrupts={key: as_str(as_object(v)["expiresAt"]) for key, v in recorded.items()},
            )
            frames = [f"data: {json_text(agui_event_to_json(event))}\n\n" for event in mapped]
            for frame in frames:
                self.assertRegex(frame, FRAME)
            recorded = [as_str(frame) for frame in as_list(case["frames"])]
            self.assertEqual((name, _canonical(frames)), (name, _canonical(recorded)))

    def test_null_omission(self) -> None:
        """FR-PRO7: given the official null-omission cases of the events lugos emits, when each
        is built with its fields, absent or given as None, and written, then the JSON equals the
        expected form: no absent field is written null, and nulls inside a value stay
        """
        cases = [as_object(case) for case in as_list(read_json(NULL_OMISSION)["stream"])]
        applied: list[str] = []
        for case in cases:
            data = as_object(case["input"])
            cls = CLASSES.get(as_str(data["type"]))
            if cls is None:
                continue
            try:
                built = [_build(cls, data, explicit) for explicit in (False, True)]
            except KeyError:
                continue
            applied.append(as_str(case["name"]))
            for event in built:
                assert isinstance(event, tuple(CLASSES.values()))
                written = agui_event_to_json(event)
                self.assertEqual((case["name"], written), (case["name"], case["expected"]))
        self.assertEqual(
            applied,
            [
                "run_started_without_parent_run_id_or_input",
                "step_started",
                "text_message_start_without_name",
                "text_message_content",
                "text_message_end",
                "tool_call_start_without_parent_message_id",
                "tool_call_args",
                "tool_call_end",
                "tool_call_result_without_role",
                "activity_snapshot_with_replace_set",
                "custom_event_with_nulls_inside_the_value",
                "run_error_without_code",
                "run_finished_without_result_or_outcome",
                "run_finished_with_success_outcome",
                "run_finished_with_sparse_interrupt_and_a_null_metadata_value",
                "run_finished_with_explicit_optional_nulls",
            ],
        )


class HandlerFixturesTest(OfflineAsyncTestCase):
    """agui_handler answers each recorded request as the reference's handler did."""

    async def test_exchanges(self) -> None:
        """FR-PRO7: given the reference's handler exchanges (a new run, a run error, an
        interrupt, one not recorded, a pending answer, a resumed run, an activity, and the
        refusals before the run), when Python's handler serves each request, then status,
        content type and body equal the reference's, each frame data: <json> and equal to the
        reference's as canonical JSON
        """
        exchanges = as_list(read_json(FIXTURES / "handler.json")["exchanges"])
        self.assertEqual(len(exchanges), 11)
        for exchange in map(as_object, exchanges):
            name = exchange["name"]
            expected = as_object(exchange["response"])
            found = answered_json(await serve_exchange(exchange))
            body = as_str(found["body"])
            if found["contentType"] == "text/event-stream":
                frames = FRAME.findall(body)
                self.assertEqual("".join(frames), body)
                recorded = FRAME.findall(as_str(expected["body"]))
                self.assertEqual((name, _canonical(frames)), (name, _canonical(recorded)))
            self.assertEqual((name, found), (name, dict(expected)))

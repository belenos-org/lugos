# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The JSON converters of lugos.core against the reference's wire fixtures (ADR 0018, section 3)."""

import json
from collections.abc import Callable
from pathlib import Path

from lugos.core import (
    UNSET,
    Absent,
    ApprovalRecord,
    Approved,
    Denied,
    ErrorPart,
    JsonValue,
    LugosConfigError,
    LugosError,
    RunFinished,
    SerializableError,
    StopEnd,
    approval_answer_from_json,
    approval_answer_to_json,
    approval_record_from_json,
    approval_record_to_json,
    approval_request_from_json,
    approval_request_to_json,
    event_from_json,
    event_to_json,
    journal_entry_from_json,
    journal_entry_to_json,
    message_from_json,
    message_to_json,
    part_from_json,
    part_to_json,
    run_end_from_json,
    run_end_to_json,
    run_record_from_json,
    run_record_to_json,
    run_state_from_json,
    run_state_to_json,
    serializable_error_from_json,
    serializable_error_to_json,
    stream_part_from_json,
    stream_part_to_json,
    to_serializable_error,
    tool_call_from_json,
    tool_call_to_json,
    tool_result_from_json,
    tool_result_to_json,
    usage_from_json,
    usage_to_json,
)
from lugos.testing import OfflineTestCase

WIRE = Path(__file__).resolve().parents[4] / "conformance" / "fixtures" / "wire"

RoundTrip = Callable[[JsonValue], JsonValue]

# The wire fixture of lugos.testing's types, which T7 converts with them.
TESTING_FIXTURES = {"cassette.json"}

# The fields where the reference tells absent from null (ADR 0018, section 3), by the prefix of
# their case names, each with the parsed value of that field.
PRESENCE: dict[str, Callable[[JsonValue], JsonValue | Absent]] = {}


def presence(prefix: str) -> Callable[[Callable[[JsonValue], JsonValue | Absent]], None]:
    """Register the reader of one absent-or-null field."""

    def register(read: Callable[[JsonValue], JsonValue | Absent]) -> None:
        PRESENCE[prefix] = read

    return register


@presence("run.finished.output")
def _finished_output(value: JsonValue) -> JsonValue | Absent:
    event = event_from_json(value)
    assert isinstance(event, RunFinished)
    return event.output


@presence("RunEnd.output")
def _end_output(value: JsonValue) -> JsonValue | Absent:
    end = run_end_from_json(value)
    assert isinstance(end, StopEnd)
    return end.output


@presence("endOutput.value")
def _state_end_output(value: JsonValue) -> JsonValue | Absent:
    return run_state_from_json(value).end_output


@presence("ApprovalRequest.carry")
def _carry(value: JsonValue) -> JsonValue | Absent:
    return approval_request_from_json(value).carry


def _approved(value: JsonValue) -> Approved:
    answer = approval_answer_from_json(value)
    assert isinstance(answer, Approved)
    return answer


@presence("ApprovalAnswer.input")
def _answer_input(value: JsonValue) -> JsonValue | Absent:
    return _approved(value).input


@presence("ApprovalAnswer.content")
def _answer_content(value: JsonValue) -> JsonValue | Absent:
    return _approved(value).content


def _record(value: JsonValue) -> ApprovalRecord:
    return approval_record_from_json(value)


@presence("ApprovalRecord.input")
def _record_input(value: JsonValue) -> JsonValue | Absent:
    return _record(value).input


@presence("ApprovalRecord.editedInput")
def _record_edited(value: JsonValue) -> JsonValue | Absent:
    return _record(value).edited_input


@presence("ApprovalRecord.content")
def _record_content(value: JsonValue) -> JsonValue | Absent:
    return _record(value).content


def via(read: Callable[[JsonValue], object], write: Callable[..., JsonValue]) -> RoundTrip:
    """Return the round trip through one type's `from_json` and `to_json`."""
    return lambda value: write(read(value))


def round_trip(fixture: str, name: str) -> RoundTrip:
    """Return the converters of one wire case, chosen by its fixture and the prefix of its name."""
    if fixture == "approval.json":
        kind = name.split(":")[0].split(".")[0]
        return {
            "ApprovalRequest": via(approval_request_from_json, approval_request_to_json),
            "ApprovalRecord": via(approval_record_from_json, approval_record_to_json),
            "ApprovalAnswer": via(approval_answer_from_json, approval_answer_to_json),
        }[kind]
    if fixture == "message.json":
        if name.endswith(" part"):
            return via(part_from_json, part_to_json)
        return via(message_from_json, message_to_json)
    if fixture == "run-record.json" and name.startswith("RunEnd"):
        return via(run_end_from_json, run_end_to_json)
    return {
        "agent-event.json": via(event_from_json, event_to_json),
        "journal-entry.json": via(journal_entry_from_json, journal_entry_to_json),
        "model-stream-part.json": via(stream_part_from_json, stream_part_to_json),
        "run-record.json": via(run_record_from_json, run_record_to_json),
        "serializable-error.json": via(serializable_error_from_json, serializable_error_to_json),
        "serialized-run-state.json": via(run_state_from_json, run_state_to_json),
        "tool-call.json": via(tool_call_from_json, tool_call_to_json),
        "tool-result.json": via(tool_result_from_json, tool_result_to_json),
        "usage.json": via(usage_from_json, usage_to_json),
    }[fixture]


def cases() -> list[tuple[str, str, str]]:
    """Every case of lugos.core's wire fixtures: its fixture, its name and its canonical text."""
    found: list[tuple[str, str, str]] = []
    for path in sorted(WIRE.glob("*.json")):
        if path.name in TESTING_FIXTURES:
            continue
        for case in json.loads(path.read_text("utf-8"))["cases"]:
            found.append((path.name, case["name"], case["json"]))
    return found


def text(value: JsonValue) -> str:
    """Return the canonical text of a wire value: sorted keys, no whitespace, as the cases are."""
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


def without_input(value: JsonValue) -> JsonValue:
    """Return a tool result's JSON without the `input` key the generator copied into it."""
    assert isinstance(value, dict)
    return {key: item for key, item in value.items() if key != "input"}


def present(value: JsonValue, field: str) -> JsonValue:
    """Return the value of an absent-or-null field in a case's JSON, read by its path."""
    keys = ["endOutput", "value"] if field == "endOutput.value" else [field.rsplit(".", 1)[1]]
    for key in keys:
        assert isinstance(value, dict)
        value = value[key]
    return value


def is_tool_result(value: JsonValue) -> bool:
    """Tell a tool result, or a tool-result part, that carries an `input` key."""
    return isinstance(value, dict) and "kind" in value and "input" in value


class WireTest(OfflineTestCase):
    """Each wire case parses into its type and writes back unchanged."""

    def test_round_trips(self) -> None:
        """FR-LANG8: given every case of conformance/fixtures/wire but the cassettes of
        lugos.testing, when each is parsed into its type with from_json and written back with
        to_json, then its canonical text equals the case's, and absent, null and present stay
        distinct through UNSET on every field where the reference tells them apart
        """
        found = cases()
        self.assertEqual(len(found), 86)
        for fixture, name, canonical in found:
            with self.subTest(f"{fixture}: {name}"):
                value: JsonValue = json.loads(canonical)
                written = round_trip(fixture, name)(value)
                if is_tool_result(value):
                    # Pinned: the generator spreads a ToolCall into four tool results; the
                    # reference's ToolResult has no `input` (decisions, 4 Dec, "M15 T6a").
                    self.assertEqual(text(written), text(without_input(value)))
                else:
                    self.assertEqual(text(written), canonical)

        seen: set[str] = set()
        for _, name, canonical in found:
            field, _, kind = name.rpartition(": ")
            read = PRESENCE.get(field)
            if read is None:
                continue
            seen.add(field)
            value = json.loads(canonical)
            with self.subTest(name):
                parsed = read(value)
                if kind == "absent":
                    self.assertIs(parsed, UNSET)
                elif kind == "null":
                    self.assertIsNone(parsed)
                else:
                    self.assertEqual(kind, "present")
                    self.assertIsNotNone(present(value, field))
                    self.assertEqual(parsed, present(value, field))
        self.assertEqual(seen, set(PRESENCE))
        self.assertEqual(len(seen), 9)

    def test_unknown_type(self) -> None:
        """FR-LANG8: given an event whose type the reference does not write, when it is parsed
        with from_json, then it raises LugosError with the code wire_invalid (divergence D-2)
        """
        unknown: JsonValue = {"type": "run.paused", "runId": "id-1"}
        with self.assertRaises(LugosError) as raised:
            event_from_json(unknown)
        self.assertEqual(raised.exception.code, "wire_invalid")

    def test_integral_floats(self) -> None:
        """JSON does not tell 1.0 from 1: an integral float reads as an integer."""
        self.assertEqual(
            event_to_json(event_from_json({"type": "step.started", "step": 1.0})),
            {"type": "step.started", "step": 1},
        )

    def test_malformed_values_raise(self) -> None:
        """A value of the wrong shape raises LugosError wire_invalid (divergence D-2)."""
        call: JsonValue = {"callId": "c", "name": "n", "input": "{}"}
        record: dict[str, JsonValue] = {
            "requestId": "r",
            "runId": "id-1",
            "assignees": [],
            "createdAt": 0,
            "expiresAt": 1,
            "status": "pending",
            "version": 0,
        }
        state = json.loads(
            next(c for f, n, c in cases() if n == "every optional field absent" and "state" in f)
        )
        malformed: list[tuple[Callable[[JsonValue], object], JsonValue]] = [
            (event_from_json, "run.started"),
            (event_from_json, {"type": "run.started", "runId": 1, "agent": "a"}),
            (event_from_json, {"type": "step.started", "step": "1"}),
            (event_from_json, {"type": "usage", "usage": {"inputTokens": 1}}),
            (
                event_from_json,
                {"type": "usage", "usage": {"inputTokens": 1, "outputTokens": 1, "estimated": 1}},
            ),
            (event_from_json, {"type": "run.finished", "stopReason": "later"}),
            (
                event_from_json,
                {"type": "decision", "hook": "beforeRun", "decision": {"kind": "proceed"}},
            ),
            (
                event_from_json,
                {"type": "decision", "hook": "beforeTool", "decision": {"kind": "maybe"}},
            ),
            (event_from_json, {"type": "tool.call", "call": "lookup"}),
            (stream_part_from_json, {"type": "finish", "finishReason": {"unified": "done"}}),
            (stream_part_from_json, {"type": "tool-input"}),
            (stream_part_from_json, {"type": "error", "error": "x", "requestSent": "no"}),
            (message_from_json, {"role": "developer", "content": []}),
            (message_from_json, {"role": "user", "content": [{"type": "tool-call", **call}]}),
            (message_from_json, {"role": "tool", "content": [{"type": "text", "text": "x"}]}),
            (message_from_json, {"role": "user", "content": "x"}),
            (part_from_json, {"type": "image", "url": "x"}),
            (tool_result_from_json, {**call, "kind": "maybe", "output": None}),
            (tool_result_from_json, {"callId": "c", "name": "n", "kind": "value"}),
            (approval_request_from_json, {"requestId": "r", "reason": "x", "effect": "delete"}),
            (approval_answer_from_json, {"answer": "maybe"}),
            (approval_answer_from_json, {"answer": "denied", "action": "accept"}),
            (approval_record_from_json, {"requestId": "r"}),
            (approval_record_from_json, {**record, "assignees": [1]}),
            (approval_record_from_json, {**record, "action": "maybe"}),
            (journal_entry_from_json, {"key": "k", "outcome": {"type": "invalid", "issues": []}}),
            (
                journal_entry_from_json,
                {"key": "k", "outcome": {"type": "coded", "code": "x", "message": "m"}},
            ),
            (journal_entry_from_json, {"key": "k", "outcome": {"type": "returned"}}),
            (run_end_from_json, {"output": 1}),
            (run_state_from_json, {**state, "version": 2}),
            (run_state_from_json, {**state, "saved": {"point": "later"}}),
            (
                run_record_from_json,
                {"runId": "r", "state": state, "status": "paused", "version": 0, "journal": []},
            ),
            (serializable_error_from_json, {"name": "E"}),
        ]
        for read, value in malformed:
            with self.subTest(text(value)):
                with self.assertRaises(LugosError) as raised:
                    read(value)
                self.assertEqual(raised.exception.code, "wire_invalid")

    def test_error_parts_hold_exceptions(self) -> None:
        """An error part may hold the exception an adapter met; its JSON form is that error's."""
        part = ErrorPart(error=LugosError("rate_limited", "slow down"), request_sent=True)
        self.assertEqual(
            stream_part_to_json(part),
            {
                "type": "error",
                "error": {"name": "LugosError", "message": "slow down", "code": "rate_limited"},
                "requestSent": True,
            },
        )
        self.assertEqual(
            to_serializable_error(TypeError("x is not a function")),
            SerializableError(name="TypeError", message="x is not a function"),
        )
        self.assertEqual(
            to_serializable_error(LugosConfigError("maxSteps must be positive")),
            SerializableError(
                name="LugosConfigError", message="maxSteps must be positive", code="config_invalid"
            ),
        )
        self.assertEqual(to_serializable_error(42), SerializableError(name="Error", message="42"))
        self.assertEqual(approval_answer_from_json({"answer": "denied"}), Denied())

    def test_forms_no_fixture_holds(self) -> None:
        """Every hook decision, and an estimated tool usage, round-trip like the fixtures' forms."""
        decisions: list[JsonValue] = [
            {"kind": "proceed"},
            {"kind": "guide", "feedback": "use the cache"},
            {"kind": "interrupt", "reason": "needs a human"},
        ]
        for decision in decisions:
            event: JsonValue = {"type": "decision", "hook": "afterModel", "decision": decision}
            with self.subTest(text(event)):
                self.assertEqual(event_to_json(event_from_json(event)), event)
        entry: JsonValue = {
            "key": "run-1:1:0",
            "outcome": {"type": "returned", "value": 1, "usage": {"estimated": True}},
        }
        self.assertEqual(journal_entry_to_json(journal_entry_from_json(entry)), entry)

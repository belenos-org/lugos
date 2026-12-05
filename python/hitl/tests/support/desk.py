# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The reference's JSON forms of the desk's inputs and outcomes, for the fixture tests.

The fixtures hold what the reference's desk took and returned as JSON; these helpers read the
inputs and write the outcomes the same way, so that they compare canonically.
"""

import json
from collections.abc import Sequence
from pathlib import Path

from lugos.core import (
    AgentEvent,
    ApprovalRecord,
    ApprovalWrite,
    JsonValue,
    approval_answer_from_json,
    approval_answer_to_json,
    approval_record_to_json,
    event_from_json,
    event_to_json,
    run_end_to_json,
    run_state_to_json,
)
from lugos.hitl import (
    AnswerInput,
    AnswerOutcome,
    RecordOptions,
    ResumePending,
    ResumeReadiness,
    ResumeReady,
    ResumeUnavailable,
    ResumeUnrecorded,
)

STEPS = Path(__file__).resolve().parents[4] / "conformance" / "fixtures" / "hitl" / "steps"


def steps_of(name: str) -> tuple[str, list[dict[str, JsonValue]]]:
    """Return the target and the steps of the fixture `name`, each step's texts parsed."""
    fixture = json.loads((STEPS / name).read_text(encoding="utf-8"))
    steps = [
        {
            "now": step["now"],
            "call": json.loads(step["call"]),
            "outcome": json.loads(step["outcome"]),
            "store": json.loads(step["store"]),
        }
        for step in fixture["steps"]
    ]
    return fixture["target"], steps


def options_from_json(value: JsonValue) -> RecordOptions:
    """Read the reference's `RecordOptions`."""
    assert isinstance(value, dict)
    assignees = value["assignees"]
    assert isinstance(assignees, list)
    ttl, asker = value["ttlMs"], value.get("asker")
    assert isinstance(ttl, int) and (asker is None or isinstance(asker, str))
    return RecordOptions(assignees=[str(name) for name in assignees], ttl_ms=ttl, asker=asker)


def input_from_json(value: JsonValue) -> AnswerInput:
    """Read the reference's `AnswerInput`: an approval answer with its `actor`."""
    assert isinstance(value, dict)
    actor = value["actor"]
    assert isinstance(actor, str)
    answer = {key: item for key, item in value.items() if key != "actor"}
    return AnswerInput(actor=actor, answer=approval_answer_from_json(answer))


def record_json(record: ApprovalRecord | None) -> JsonValue:
    """Return a record as the reference writes it, or `null`."""
    return None if record is None else approval_record_to_json(record)


def records_json(records: Sequence[ApprovalRecord]) -> JsonValue:
    """Return records as the reference writes them."""
    return [approval_record_to_json(record) for record in records]


def writes_json(writes: Sequence[ApprovalWrite]) -> JsonValue:
    """Return the writes of `record` as the reference writes them."""
    return [
        {"kind": write.kind, "record": approval_record_to_json(write.record)} for write in writes
    ]


def outcome_json(outcome: AnswerOutcome) -> JsonValue:
    """Return an answer's outcome as the reference writes it: `{ kind, record? }`."""
    if outcome.record is None:
        return {"kind": outcome.kind}
    return {"kind": outcome.kind, "record": approval_record_to_json(outcome.record)}


def readiness_json(readiness: ResumeReadiness) -> JsonValue:
    """Return what `resume_options` gave as the reference writes it, without the `durable` port."""
    match readiness:
        case ResumeReady():
            approvals: dict[str, JsonValue] = {
                key: approval_answer_to_json(answer) for key, answer in readiness.approvals.items()
            }
            return {
                "ready": True,
                "resume": run_state_to_json(readiness.resume),
                "approvals": approvals,
                "version": readiness.version,
            }
        case ResumePending():
            return {"ready": False, "pending": records_json(readiness.pending)}
        case ResumeUnavailable():
            return {"ready": False, "reason": readiness.reason}
        case ResumeUnrecorded():
            requests: list[JsonValue] = [event_to_json(event) for event in readiness.requests]
            return {"ready": False, "reason": "unrecorded", "requests": requests}
        case _:
            return {"ready": False, "reason": "ended", "end": run_end_to_json(readiness.end)}


def events_from_json(value: JsonValue) -> list[AgentEvent]:
    """Return the events of a JSON list of events."""
    assert isinstance(value, list)
    return [event_from_json(event) for event in value]

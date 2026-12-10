# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Cases from finished runs (ADR 0014, section 3).

The input is the caller's or read from the run's own place, never guessed; the system message,
which holds trusted instructions, is never copied.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import NoReturn, overload

from lugos.core import (
    Absent,
    AgentEvent,
    AssistantMessage,
    ErrorEnd,
    ImagePart,
    JsonValue,
    LugosConfigError,
    RunFailed,
    RunFinished,
    RunInput,
    RunRecord,
    TextPart,
    ToolCall,
    UserMessage,
)

from .score import EvalCase, Expected, TrajectoryEntry
from .trajectory import trajectory_entry, trajectory_of


@dataclass(frozen=True, slots=True, kw_only=True)
class RunCase(EvalCase):
    """A case recorded from a run: its input, and the output and trajectory it expects."""

    input: str


def _refuse(why: str) -> NoReturn:
    raise LugosConfigError(f"caseFromRun records only runs ended with end: {why}")


def _expected(output: JsonValue | Absent, trajectory: list[TrajectoryEntry]) -> Expected:
    return Expected(output=output, trajectory=tuple(trajectory))


def _from_events(id: str, input: str, events: Sequence[AgentEvent]) -> RunCase:
    if input == "":
        raise LugosConfigError("caseFromRun needs a non-empty input")
    endings = [e for e in events if isinstance(e, (RunFinished, RunFailed))]
    if not endings:
        _refuse("no run.finished")
    last = endings[-1]
    if isinstance(last, RunFailed):
        _refuse(f"run.error {last.error.code or last.error.name}")
    if last.stop_reason != "end":
        _refuse(f"stop reason {last.stop_reason}")
    return RunCase(id=id, input=input, expected=_expected(last.output, trajectory_of(events)))


def _from_record(record: RunRecord, id: str | None) -> RunCase:
    end, state = record.end, record.state
    if record.status != "ended" or end is None:
        _refuse(f"status {record.status}")
    if isinstance(end, ErrorEnd):
        _refuse(f"end.error {end.error.code or end.error.name}")
    if end.stop_reason != "end":
        _refuse(f"stop reason {end.stop_reason}")
    # Without a conversation the run's input is its first user message, after any system message.
    # With one, stored exchanges come first, so only the state's own input is the run's.
    users = [m for m in state.messages if isinstance(m, UserMessage)]
    first = users[0].content if users else ""
    input = _text_of(first if state.conversation is None else state.conversation.input)
    # Stored exchanges hold text only, so every tool-call part belongs to this run.
    trajectory = [
        trajectory_entry(part)
        for message in state.messages
        if isinstance(message, AssistantMessage)
        for part in message.content
        if isinstance(part, ToolCall)
    ]
    if input == "":
        raise LugosConfigError("caseFromRun found no user input in the record")
    run_id = record.run_id if id is None else id
    return RunCase(id=run_id, input=input, expected=_expected(end.output, trajectory))


def _text_of(input: RunInput) -> str:
    """Return a run input as text. Until cases of parts (M21 T6), a media part is refused."""
    if isinstance(input, str):
        return input
    for part in input:
        if not isinstance(part, TextPart):
            kind = "image" if isinstance(part, ImagePart) else "file"
            raise LugosConfigError(f"caseFromRun reads no {kind} part yet")
    return "".join(part.text for part in input if isinstance(part, TextPart))


@overload
def case_from_run(*, id: str, input: str, events: Sequence[AgentEvent]) -> RunCase: ...


@overload
def case_from_run(*, record: RunRecord, id: str | None = None) -> RunCase: ...


def case_from_run(
    *,
    id: str | None = None,
    input: str | None = None,
    events: Sequence[AgentEvent] | None = None,
    record: RunRecord | None = None,
) -> RunCase:
    """Build a case from a run that ended with stop reason `end`.

    The run is its events with the caller's `id` and `input`, or a durable run `record` (its id
    by default). The case holds the input, the run's output as `expected.output` and the tool
    calls the model asked for as `expected.trajectory`. Any other end, a missing end or a record
    not yet ended raises `LugosConfigError` naming why.
    """
    if record is not None:
        return _from_record(record, id)
    return _from_events(id or "", input or "", events or ())

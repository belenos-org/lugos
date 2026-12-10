# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""How tool calls and runs end, as a durable run's journal and record keep them."""

from dataclasses import dataclass
from typing import ClassVar, Literal, TypeAlias

from .content import ContentPart
from .decision import Elicitation
from .events import StopReason
from .json import UNSET, Absent, JsonObject, JsonValue, read, read_as, tag, write
from .run_state import CheckpointPoint, SerializedRunState
from .serializable_error import SerializableError
from .tool_call import Effect, ToolErrorCode
from .usage import PartialUsage


@tag("type", "returned")
@dataclass(frozen=True, slots=True, kw_only=True)
class Returned:
    """The tool returned `value`; `usage` is what it reported, if anything."""

    value: JsonValue
    usage: PartialUsage | None = None


@tag("type", "attached")
@dataclass(frozen=True, slots=True, kw_only=True)
class Attached:
    """The tool returned tool content: its JSON `value` and its parts, already checked."""

    value: JsonValue
    content: tuple[ContentPart, ...]
    usage: PartialUsage | None = None


@tag("type", "coded")
@dataclass(frozen=True, slots=True, kw_only=True)
class Coded:
    """The tool returned a coded tool error."""

    code: ToolErrorCode
    message: str
    usage: PartialUsage | None = None


@tag("type", "threw")
@dataclass(frozen=True, slots=True, kw_only=True)
class Threw:
    """The tool raised `error`."""

    error: SerializableError
    usage: PartialUsage | None = None


JournaledOutcome: TypeAlias = Returned | Attached | Coded | Threw
"""The outcome of a `write` or `external` tool call that a journal entry keeps."""


@dataclass(frozen=True, slots=True, kw_only=True)
class InvalidInput:
    """The tool call's input failed the tool's validation, with these issues."""

    issues: tuple[str, ...]
    usage: PartialUsage | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class ApprovalNeeded:
    """The tool call waits for an approval, or for the user's answer to `elicitation`.

    `carry` is the opaque state the tool gave with its question: absent (`UNSET`) or any JSON value.
    """

    request_id: str
    effect: Effect
    elicitation: Elicitation | None = None
    carry: JsonValue | Absent = UNSET
    usage: PartialUsage | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class UnknownOutcome:
    """The tool call may have run: its begin is journaled and its settle is not."""

    request_id: str
    effect: Effect
    idempotent: bool
    usage: PartialUsage | None = None


ToolOutcome: TypeAlias = (
    Returned | Attached | Threw | Coded | InvalidInput | ApprovalNeeded | UnknownOutcome
)
"""How the shell's run of one tool call ended: validation, then execution, with the usage the
tool reported, if any."""


@dataclass(frozen=True, slots=True, kw_only=True)
class JournalEntry:
    """A journal entry of a `write` or `external` tool call, by idempotency key.

    `attempt` is the request id of the approved unknown-outcome request that allowed this attempt;
    `outcome` is None while the tool call's outcome is unknown.
    """

    key: str
    attempt: str | None = None
    outcome: JournaledOutcome | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class StopEnd:
    """A run that finished: its stop reason, and its output as JSON data, if any (`UNSET`)."""

    stop_reason: StopReason
    output: JsonValue | Absent = UNSET


@dataclass(frozen=True, slots=True, kw_only=True)
class ErrorEnd:
    """A run that failed, with its error."""

    error: SerializableError


RunEnd: TypeAlias = ErrorEnd | StopEnd
"""How a run ended."""


@dataclass(frozen=True, slots=True, kw_only=True)
class SaveState:
    """A save point that writes the run's state: a checkpoint, or the state of an interrupt."""

    point: CheckpointPoint | Literal["interrupt"]
    state: SerializedRunState


@dataclass(frozen=True, slots=True, kw_only=True)
class SaveEntry:
    """A save point that writes a journal entry: before a tool call executes, or once it settled."""

    point: Literal["begin", "settle"]
    entry: JournalEntry


@dataclass(frozen=True, slots=True, kw_only=True)
class SaveEnd:
    """The save point that writes how the run ended, with its last state."""

    point: ClassVar[Literal["end"]] = "end"
    state: SerializedRunState
    end: RunEnd


Save: TypeAlias = SaveState | SaveEntry | SaveEnd
"""What a save point writes (ADR 0008, section 2)."""


def journal_entry_to_json(entry: JournalEntry) -> JsonObject:
    """Return the reference's JSON form of a journal entry."""
    return write(JournalEntry, entry)


def journal_entry_from_json(value: JsonValue, where: str = "entry") -> JournalEntry:
    """Read a journal entry."""
    return read(JournalEntry, value, where)


def run_end_to_json(end: RunEnd) -> JsonObject:
    """Return the reference's JSON form of a run end."""
    return write(RunEnd, end)


def run_end_from_json(value: JsonValue, where: str = "end") -> RunEnd:
    """Read a run end: an `error`, or else a stop reason."""
    end = read_as(RunEnd, value, where)
    assert isinstance(end, RunEnd)
    return end

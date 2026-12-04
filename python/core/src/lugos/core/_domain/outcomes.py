# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""How tool calls and runs end, as a durable run's journal and record keep them."""

from dataclasses import dataclass
from typing import TypeAlias

from .events import StopReason
from .json import UNSET, Absent, JsonObject, JsonValue, read, read_as, tag, write
from .serializable_error import SerializableError
from .tool_call import ToolErrorCode
from .usage import PartialUsage


@tag("type", "returned")
@dataclass(frozen=True, slots=True, kw_only=True)
class Returned:
    """The tool returned `value`; `usage` is what it reported, if anything."""

    value: JsonValue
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


JournaledOutcome: TypeAlias = Returned | Coded | Threw
"""The outcome of a `write` or `external` tool call that a journal entry keeps."""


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

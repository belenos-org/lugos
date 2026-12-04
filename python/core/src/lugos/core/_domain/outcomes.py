# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""How tool calls and runs end, as a durable run's journal and record keep them."""

from dataclasses import dataclass
from typing import TypeAlias

from .events import STOP_REASONS, StopReason
from .json import (
    UNSET,
    Absent,
    JsonObject,
    JsonValue,
    Reader,
    invalid,
    optional,
    put,
    put_some,
    read_choice,
    read_json,
    read_object,
    read_optional_str,
    read_str,
    read_value,
)
from .serializable_error import (
    SerializableError,
    serializable_error_from_json,
    serializable_error_to_json,
)
from .tool_call import TOOL_ERROR_CODES, ToolErrorCode
from .usage import PartialUsage, partial_usage_from_json, partial_usage_to_json


@dataclass(frozen=True, slots=True, kw_only=True)
class Returned:
    """The tool returned `value`; `usage` is what it reported, if anything."""

    value: JsonValue
    usage: PartialUsage | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class Coded:
    """The tool returned a coded tool error."""

    code: ToolErrorCode
    message: str
    usage: PartialUsage | None = None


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


RunEnd: TypeAlias = StopEnd | ErrorEnd
"""How a run ended."""


def journal_entry_to_json(entry: JournalEntry) -> JsonObject:
    """Return the reference's JSON form of a journal entry."""
    value: JsonObject = {"key": entry.key}
    put_some(value, "attempt", entry.attempt)
    put_some(value, "outcome", None if entry.outcome is None else _outcome_to_json(entry.outcome))
    return value


def _outcome_to_json(outcome: JournaledOutcome) -> JsonObject:
    match outcome:
        case Returned(value=returned):
            value: JsonObject = {"type": "returned", "value": returned}
        case Coded(code=code, message=message):
            value = {"type": "coded", "code": code, "message": message}
        case Threw(error=error):
            value = {"type": "threw", "error": serializable_error_to_json(error)}
    usage = outcome.usage
    put_some(value, "usage", None if usage is None else partial_usage_to_json(usage))
    return value


def _read_outcome(value: Reader, key: str, where: str) -> JournaledOutcome:
    item = read_object(value.get(key), f"{where}.{key}")
    kind = item.get("type")
    usage = optional(item, "usage", where, lambda v, k, w: partial_usage_from_json(v.get(k), w))
    if kind == "returned":
        return Returned(value=read_value(item, "value", where), usage=usage)
    if kind == "coded":
        return Coded(
            code=read_choice(item.get("code"), TOOL_ERROR_CODES, f"{where}.code"),
            message=read_str(item, "message", where),
            usage=usage,
        )
    if kind == "threw":
        return Threw(error=serializable_error_from_json(item.get("error")), usage=usage)
    raise invalid(f"{where}.{key}.type", "returned, coded or threw")


def journal_entry_from_json(value: JsonValue, where: str = "entry") -> JournalEntry:
    """Read a journal entry."""
    item = read_object(value, where)
    return JournalEntry(
        key=read_str(item, "key", where),
        attempt=read_optional_str(item, "attempt", where),
        outcome=optional(item, "outcome", where, _read_outcome),
    )


def run_end_to_json(end: RunEnd) -> JsonObject:
    """Return the reference's JSON form of a run end."""
    match end:
        case StopEnd(stop_reason=stop_reason, output=output):
            value: JsonObject = {"stopReason": stop_reason}
            put(value, "output", output)
            return value
        case ErrorEnd(error=error):
            return {"error": serializable_error_to_json(error)}


def run_end_from_json(value: JsonValue, where: str = "end") -> RunEnd:
    """Read a run end."""
    item = read_object(value, where)
    if "error" in item:
        return ErrorEnd(error=serializable_error_from_json(item["error"], f"{where}.error"))
    return StopEnd(
        stop_reason=read_choice(item.get("stopReason"), STOP_REASONS, f"{where}.stopReason"),
        output=read_json(item, "output"),
    )

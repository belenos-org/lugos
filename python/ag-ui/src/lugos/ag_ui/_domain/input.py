# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""lugos's own check of a `RunAgentInput` body (ADR 0006, section 4).

Only what the handler relies on is checked; the keys it does not know are kept, unchecked, in the
`fields` of each value, for forward compatibility.
"""

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Literal, TypeVar

from lugos.core import UNSET, Absent, JsonValue

_T = TypeVar("_T")


@dataclass(frozen=True, slots=True, kw_only=True)
class AguiMessage:
    """A client message: a string `role`, and the whole message as sent, untrusted and unchecked."""

    role: str
    fields: Mapping[str, JsonValue]


@dataclass(frozen=True, slots=True, kw_only=True)
class AguiResumeEntry:
    """One answer to an interrupt, as the client sent it; `payload` is `UNSET` when absent."""

    interrupt_id: str
    status: Literal["resolved", "cancelled"]
    payload: JsonValue | Absent
    fields: Mapping[str, JsonValue]


@dataclass(frozen=True, slots=True, kw_only=True)
class AguiRunInput:
    """A `RunAgentInput` body that passed the check.

    `thread_id` and `run_id` are non-empty, every message has a string role, and `resume` holds
    well-formed entries, or is None when the body has none. `fields` is the whole body as sent:
    its other keys (`tools`, `context`, `state`, `forwardedProps`, ...) are unchecked and never
    reach the model.
    """

    thread_id: str
    run_id: str
    messages: tuple[AguiMessage, ...]
    resume: tuple[AguiResumeEntry, ...] | None
    fields: Mapping[str, JsonValue]


def _message(value: JsonValue) -> AguiMessage | None:
    if not isinstance(value, dict) or not isinstance(role := value.get("role"), str):
        return None
    return AguiMessage(role=role, fields=value)


def _entry(value: JsonValue) -> AguiResumeEntry | None:
    if not isinstance(value, dict) or not isinstance(interrupt_id := value.get("interruptId"), str):
        return None
    status = value.get("status")
    payload = value.get("payload", UNSET)
    match status:
        case "resolved" | "cancelled":
            return AguiResumeEntry(
                interrupt_id=interrupt_id, status=status, payload=payload, fields=value
            )
        case _:
            return None


def _all(value: JsonValue, read: Callable[[JsonValue], _T | None]) -> tuple[_T, ...] | None:
    if not isinstance(value, list):
        return None
    items = [read(item) for item in value]
    return None if None in items else tuple(item for item in items if item is not None)


def read_run_input(value: JsonValue) -> AguiRunInput | None:
    """Return the checked body, or None when `value` is not an acceptable `RunAgentInput`."""
    if not isinstance(value, dict):
        return None
    thread_id, run_id = value.get("threadId"), value.get("runId")
    if not isinstance(thread_id, str) or not isinstance(run_id, str) or "" in (thread_id, run_id):
        return None
    messages = _all(value.get("messages"), _message)
    resume = None if "resume" not in value else _all(value["resume"], _entry)
    if messages is None or ("resume" in value and resume is None):
        return None
    return AguiRunInput(
        thread_id=thread_id, run_id=run_id, messages=messages, resume=resume, fields=value
    )

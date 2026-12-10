# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""What a `SendMessage` reply gives the model (ADR 0011, sections 8 and 9).

Read from its JSON: a value, an ask for a task in `INPUT_REQUIRED`, or a `tool_failed` error.
"""

import re
from collections.abc import Sequence

from lugos.core import Elicitation, JsonValue, ToolElicitation, ToolError

from .card import JsonRecord, is_record


def failed(message: str) -> ToolError:
    """Return a failed tool call, as a value for the model."""
    return ToolError(code="tool_failed", message=message)


FORM: JsonRecord = {
    "type": "object",
    "properties": {"reply": {"type": "string", "title": "Reply"}},
    "required": ["reply"],
}
"""The one flat form that holds free text (ADR 0011, section 9)."""


def _parts_of(holder: JsonValue) -> list[JsonValue]:
    parts = holder.get("parts") if is_record(holder) else None
    return parts if isinstance(parts, list) else []


def _text_of(parts: Sequence[JsonValue]) -> str:
    texts = [part.get("text") for part in parts if is_record(part)]
    return "\n".join(text for text in texts if isinstance(text, str))


def _byte_count(base64: str) -> int:
    """Return the decoded size of base64 text, without decoding it."""
    return len(re.sub(r"[=\s]", "", base64)) * 3 // 4


def _strings(part: JsonRecord, *keys: str) -> JsonRecord:
    return {key: part[key] for key in keys if isinstance(part.get(key), str)}


def _value_from(parts: Sequence[JsonValue]) -> JsonRecord:
    """Return the parts as the model reads them: text joined, data values, files by reference."""
    data: list[JsonValue] = []
    files: list[JsonValue] = []
    for part in parts:
        if not is_record(part):
            continue
        if "data" in part:
            data.append(part["data"])
        about = _strings(part, "filename", "mediaType")
        url, raw = part.get("url"), part.get("raw")
        if isinstance(url, str):
            files.append({"url": url, **about})
        elif isinstance(raw, str):
            files.append({**about, "bytes": _byte_count(raw)})
    value: JsonRecord = {"text": _text_of(parts)}
    if data:
        value["data"] = data
    if files:
        value["files"] = files
    return value


def message_value(message: JsonValue) -> JsonRecord:
    """Return the value of a direct `Message` reply: its parts."""
    return _value_from(_parts_of(message))


def task_outcome(
    task: JsonValue, *, name: str, round: int, max_rounds: int
) -> JsonRecord | ToolElicitation | ToolError:
    """Return a value, an ask or a failure naming its state, for a `Task` reply.

    `round` is the round of the message just sent.
    """
    record = task if is_record(task) else {}
    task_id = record.get("id")
    task_id = task_id if isinstance(task_id, str) else ""
    context_id = record.get("contextId")
    context_id = context_id if isinstance(context_id, str) else ""
    status = record.get("status")
    status = status if is_record(status) else {}
    state = status.get("state")
    state = state if isinstance(state, str) else "TASK_STATE_UNSPECIFIED"
    said = _parts_of(status.get("message"))
    if state == "TASK_STATE_COMPLETED":
        artifacts = record.get("artifacts")
        held = [p for a in artifacts for p in _parts_of(a)] if isinstance(artifacts, list) else []
        return _value_from(held or said) | {"taskId": task_id, "contextId": context_id}
    if state == "TASK_STATE_INPUT_REQUIRED":
        if round + 1 > max_rounds:
            return failed(f"the remote agent {name} asked for input more than {max_rounds} times")
        message = _text_of(said) or f"The remote agent {name} needs more input."
        return ToolElicitation(
            elicitation=Elicitation(message=message, requested_schema=FORM),
            carry={"taskId": task_id, "contextId": context_id, "round": round + 1},
        )
    text = _text_of(said)
    return failed(f"the remote task {task_id} is in {state}" + (f": {text}" if text else ""))

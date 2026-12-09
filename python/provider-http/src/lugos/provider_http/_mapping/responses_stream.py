# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Open Responses 2026-04-24 events folded into stream parts.

Text deltas come out as they arrive; function calls and the finish part at the end of the stream.
Every event this fold does not name is ignored, and only a terminal event is required. A reasoning
item with encrypted content, or with raw reasoning text when the model asks for it, becomes
provider data when it is done.
"""

import json
from collections.abc import Mapping
from dataclasses import dataclass, replace

from lugos.core import (
    ErrorPart,
    FinishPart,
    FinishReason,
    JsonValue,
    ModelStreamPart,
    ProviderDataPart,
    ReportedUsage,
    TextDeltaPart,
    ToolCall,
)

from .errors import ProviderError, error_from_envelope
from .request import JsonObject
from .stream import invalid_json
from .usage import field_of, reported_usage

_INCOMPLETE = {
    "max_output_tokens": FinishReason(unified="length"),
    "content_filter": FinishReason(unified="content-filter"),
}


def _text(value: JsonValue) -> str | None:
    return value if isinstance(value, str) else None


def reasoning_item(item: Mapping[str, JsonValue], reasoning_text: bool) -> JsonObject | None:
    """Return a reasoning item as kept and sent back, or None when it holds nothing to keep.

    Raw `reasoning_text` content is kept only with `reasoning_text`.
    """
    encrypted = _text(item.get("encrypted_content"))
    raw = item.get("content") if reasoning_text else None
    content: list[JsonValue] = [
        {"type": "reasoning_text", "text": part["text"]}
        for part in (raw if isinstance(raw, list) else [])
        if isinstance(part, dict)
        and part.get("type") == "reasoning_text"
        and isinstance(part.get("text"), str)
    ]
    if encrypted is None and not content:
        return None
    summary = item.get("summary")
    kept: JsonObject = {
        "type": "reasoning",
        "summary": summary if isinstance(summary, list) else [],
    }
    if encrypted is not None:
        kept["encrypted_content"] = encrypted
    if content:
        kept["content"] = content
    return kept


@dataclass(slots=True)
class _Call:
    index: int
    call_id: str
    name: str
    input: str


def _call_of(index: int, item: JsonValue) -> _Call | None:
    """Return a `function_call` item as a call at `index`, or None for any other item."""
    if not isinstance(item, dict) or item.get("type") != "function_call":
        return None
    return _Call(
        index,
        _text(item.get("call_id")) or "",
        _text(item.get("name")) or "",
        _text(item.get("arguments")) or "",
    )


def _usage_of(value: JsonValue) -> ReportedUsage | None:
    """Return the usage of a terminal response.

    `cache_write_tokens` is outside the pinned 2026-04-24 schema excerpt, but servers send it
    (live-m7), so it is read as the chat format reads it (lugos-29d).
    """
    details = field_of(value, "input_tokens_details")
    return reported_usage(
        input_tokens=field_of(value, "input_tokens"),
        output_tokens=field_of(value, "output_tokens"),
        cached_input_tokens=field_of(details, "cached_tokens"),
        cache_write_input_tokens=field_of(details, "cache_write_tokens"),
        reasoning_tokens=field_of(field_of(value, "output_tokens_details"), "reasoning_tokens"),
    )


class ResponsesFold:
    """The events of one Open Responses stream, for provider data from `source`."""

    def __init__(self, source: str, reasoning_text: bool) -> None:
        """Start before the first event."""
        self.source, self.reasoning_text = source, reasoning_text
        self.calls: list[_Call] = []
        self.message: int | None = None
        """The `output_index` of the first message item, once one arrived."""
        self.terminal: tuple[FinishReason, ReportedUsage | None, list[JsonValue]] | None = None
        """The end the terminal event gave: its finish reason, usage and output items."""

    @property
    def finished(self) -> bool:
        """Whether the terminal event arrived: what follows it is not read."""
        return self.terminal is not None

    def _reasoning_of(self, index: int, item: JsonValue) -> ProviderDataPart | None:
        """Return the provider data of a done reasoning item worth keeping, with what preceded it.

        That is whether a message item did, and how many function calls.
        """
        if not isinstance(item, dict) or item.get("type") != "reasoning":
            return None
        kept = reasoning_item(item, self.reasoning_text)
        if kept is None:
            return None
        before = sum(call.index < index for call in self.calls)
        text = self.message is not None and self.message < index
        data: JsonObject = {"item": kept, "text": text, "calls": before}
        return ProviderDataPart(source=self.source, data=data)

    def _upsert(self, call: _Call, item: JsonValue) -> None:
        """Put `call` in place of the one at its `output_index`, or add it.

        An item without `arguments` keeps the arguments its deltas built.
        """
        found = next((other for other in self.calls if other.index == call.index), None)
        if found is None:
            self.calls.append(call)
            return
        if not (isinstance(item, dict) and isinstance(item.get("arguments"), str)):
            call.input = found.input
        self.calls[self.calls.index(found)] = call

    def _terminal(self, completed: bool, response: Mapping[str, JsonValue]) -> None:
        details = response.get("incomplete_details")
        reason = "completed" if completed else _text(field_of(details, "reason"))
        if completed:
            finish = FinishReason(unified="stop")
        else:
            finish = _INCOMPLETE.get(reason or "", FinishReason(unified="other"))
        output = response.get("output")
        self.terminal = (
            replace(finish, raw=reason),
            _usage_of(response.get("usage")),
            output if isinstance(output, list) else [],
        )

    def read(self, data: str, status: int) -> list[ModelStreamPart]:
        """Fold one SSE `data` field. `status` is the HTTP status of the response being read."""
        if data.strip() == "[DONE]":
            return []
        try:
            event: JsonValue = json.loads(data)
        except ValueError as cause:
            return invalid_json(status, cause)
        if not isinstance(event, dict):
            return []
        response = event.get("response")
        response = response if isinstance(response, dict) else {}
        index = event.get("output_index")
        index = index if isinstance(index, int) and not isinstance(index, bool) else -1
        kind, item = event.get("type"), event.get("item")
        if kind == "response.output_text.delta":
            delta = _text(event.get("delta"))
            return [TextDeltaPart(delta=delta)] if delta else []
        if kind in ("response.output_item.added", "response.output_item.done"):
            call = _call_of(index, item)
            if call is not None:
                self._upsert(call, item)
            if isinstance(item, dict) and item.get("type") == "message" and self.message is None:
                self.message = index
            reasoning = self._reasoning_of(index, item) if kind.endswith(".done") else None
            return [] if reasoning is None else [reasoning]
        if kind == "response.function_call_arguments.delta":
            # Matched by `output_index`, which every delta carries: item ids may be empty.
            for call in self.calls:
                if call.index == index:
                    call.input += _text(event.get("delta")) or ""
            return []
        if kind in ("response.completed", "response.incomplete"):
            self._terminal(kind == "response.completed", response)
            return []
        if kind in ("error", "response.failed"):
            envelope = event if kind == "error" else {"error": response.get("error")}
            error = error_from_envelope(status, envelope) or ProviderError(
                status=status, message="The response failed"
            )
            return [ErrorPart(error=error)]
        return []

    def end(self) -> list[ModelStreamPart]:
        """Return the closing parts: the streamed calls, the terminal output's others, `finish`.

        The streamed function calls come in `output_index` order, then the terminal output's
        calls that no streamed item carried. Without a terminal event, the finish reason is
        `interrupted`; after `response.completed`, it is `tool-calls` when any tool call came out.
        """
        streamed = sorted(self.calls, key=lambda call: call.index)
        known = {call.call_id for call in streamed}
        output = self.terminal[2] if self.terminal else []
        late = [call for index, item in enumerate(output) if (call := _call_of(index, item))]
        calls = [*streamed, *(call for call in late if call.call_id not in known)]
        parts: list[ModelStreamPart] = [
            ToolCall(call_id=call.call_id, name=call.name, input=call.input) for call in calls
        ]
        if self.terminal is None:
            return [*parts, FinishPart(finish_reason=FinishReason(unified="interrupted"))]
        reason, usage, _ = self.terminal
        if reason.unified == "stop" and calls:
            reason = replace(reason, unified="tool-calls")
        return [*parts, FinishPart(finish_reason=reason, usage=usage)]

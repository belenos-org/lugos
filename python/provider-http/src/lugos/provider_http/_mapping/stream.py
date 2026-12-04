# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Server-sent chat-completion chunks folded into stream parts.

Text deltas come out as they arrive; tool calls, assembled by index (or by id when a server sends
no index), and the finish part come out at the end of the stream.
"""

import json
from dataclasses import replace

from lugos.core import (
    ErrorPart,
    FinishPart,
    FinishReason,
    JsonValue,
    ModelStreamPart,
    ReportedUsage,
    TextDeltaPart,
    ToolCall,
)

from .errors import ProviderError, error_from_envelope
from .usage import field_of, reported_usage

_UNIFIED = {
    "stop": FinishReason(unified="stop"),
    "length": FinishReason(unified="length"),
    "content_filter": FinishReason(unified="content-filter"),
    "tool_calls": FinishReason(unified="tool-calls"),
    "function_call": FinishReason(unified="tool-calls"),
    "error": FinishReason(unified="error"),
}
_OTHER = FinishReason(unified="other")


def _usage_of(value: JsonValue) -> ReportedUsage | None:
    prompt, completion = (
        field_of(value, "prompt_tokens_details"),
        field_of(value, "completion_tokens_details"),
    )
    return reported_usage(
        input_tokens=field_of(value, "prompt_tokens"),
        output_tokens=field_of(value, "completion_tokens"),
        cached_input_tokens=field_of(prompt, "cached_tokens"),
        cache_write_input_tokens=field_of(prompt, "cache_write_tokens"),
        reasoning_tokens=field_of(completion, "reasoning_tokens"),
    )


def invalid_json(status: int, cause: ValueError) -> list[ModelStreamPart]:
    """Return the error part of an event whose data is not JSON."""
    error = ProviderError(status=status, message="Invalid JSON in the event stream")
    error.__cause__ = cause
    return [ErrorPart(error=error)]


class _Call:
    def __init__(self, index: int, id: str, name: str) -> None:
        self.index, self.id, self.name, self.input = index, id, name, ""


def _text(value: JsonValue) -> str:
    return value if isinstance(value, str) else ""


class ChunkFold:
    """The chat-completion chunks of one stream."""

    def __init__(self) -> None:
        """Start before the first chunk."""
        self.calls: list[_Call] = []
        self.finish_reason: str | None = None
        self.usage: ReportedUsage | None = None
        self.finished = False

    def read(self, data: str, status: int) -> list[ModelStreamPart]:
        """Fold one SSE `data` field. `status` is the HTTP status of the response being read."""
        if data.strip() == "[DONE]":
            self.finished = True
            return []
        try:
            value: JsonValue = json.loads(data)
        except ValueError as cause:
            return invalid_json(status, cause)
        failure = error_from_envelope(status, value)
        if failure is not None:
            return [ErrorPart(error=failure)]
        if not isinstance(value, dict):
            return []
        parts: list[ModelStreamPart] = []
        self.usage = _usage_of(value.get("usage")) or self.usage
        choices = value.get("choices")
        for choice in choices if isinstance(choices, list) else []:
            if not isinstance(choice, dict) or choice.get("index", 0) != 0:
                continue
            delta = choice.get("delta")
            content = delta.get("content") if isinstance(delta, dict) else None
            if isinstance(content, str) and content:
                parts.append(TextDeltaPart(delta=content))
            fragments = delta.get("tool_calls") if isinstance(delta, dict) else None
            for fragment in fragments if isinstance(fragments, list) else []:
                self._merge(fragment)
            reason = choice.get("finish_reason")
            if isinstance(reason, str):
                self.finish_reason = reason
        return parts

    def _merge(self, fragment: JsonValue) -> None:
        """Add a tool-call fragment to the call it continues, or start a call.

        With an `index`, it continues the call of that index. Without one, as some servers send: a
        new `id` starts a new call, and a fragment with neither continues the call started last.
        """
        if not isinstance(fragment, dict):
            return
        id, index = _text(fragment.get("id")), fragment.get("index")
        index = index if isinstance(index, int) and not isinstance(index, bool) else None
        last = self.calls[-1] if self.calls else None
        if index is not None:
            call = next((call for call in self.calls if call.index == index), None)
        else:
            call = last if id in ("", last.id if last else "") else None
        function = fragment.get("function")
        function = function if isinstance(function, dict) else {}
        if call is None:
            if index is None:
                index = max((other.index for other in self.calls), default=-1) + 1
            call = _Call(index, id, "")
            self.calls.append(call)
        call.id = call.id or id
        call.name = call.name or _text(function.get("name"))
        call.input += _text(function.get("arguments"))

    def end(self) -> list[ModelStreamPart]:
        """Return the closing parts: each tool call in index order, as sent, then `finish`.

        Without a finish reason, the reason is `other` after `[DONE]`, `interrupted` without.
        """
        raw = self.finish_reason
        reason = (
            replace(_UNIFIED.get(raw, _OTHER), raw=raw)
            if raw is not None
            else FinishReason(unified="other" if self.finished else "interrupted")
        )
        calls = sorted(self.calls, key=lambda call: call.index)
        return [
            *(ToolCall(call_id=call.id, name=call.name, input=call.input) for call in calls),
            FinishPart(finish_reason=reason, usage=self.usage),
        ]

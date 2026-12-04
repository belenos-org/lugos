# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Messages API events folded into stream parts.

Text deltas come out as they arrive; a tool call and a thinking block (as provider data, with what
came before it) at their block's stop; `finish` at the end. Events this fold does not name are
ignored.
"""

import json
from dataclasses import replace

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
from .stream import invalid_json
from .usage import field_of, reported_usage

_FINISH = {
    "end_turn": FinishReason(unified="stop"),
    "stop_sequence": FinishReason(unified="stop"),
    "tool_use": FinishReason(unified="tool-calls"),
    "max_tokens": FinishReason(unified="length"),
    "model_context_window_exceeded": FinishReason(unified="length"),
    "refusal": FinishReason(unified="content-filter"),
    # The reply is unfinished: the core takes it as incomplete, never as the answer.
    "pause_turn": FinishReason(unified="interrupted"),
}
_OTHER = FinishReason(unified="other")


def _count(value: JsonValue) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) else 0


def _text(value: JsonValue) -> str:
    return value if isinstance(value, str) else ""


class _Tool:
    def __init__(self, id: str, name: str) -> None:
        self.id, self.name, self.json = id, name, ""


class MessagesFold:
    """The events of one Messages stream, for provider data from `source` (`messages/<name>`)."""

    def __init__(self, source: str) -> None:
        """Start before the first event."""
        self.source = source
        self.blocks: dict[int, _Tool | dict[str, JsonValue]] = {}
        """The open tool and thinking blocks, by index."""
        self.text = False
        self.calls = 0
        self.usage: ReportedUsage | None = None
        self.stop_reason: str | None = None
        self.finished = False
        """Whether `message_stop` arrived: what follows it is not read."""

    def read(self, data: str, status: int) -> list[ModelStreamPart]:
        """Fold one SSE `data` field. `status` is the HTTP status of the response being read."""
        try:
            event: JsonValue = json.loads(data)
        except ValueError as cause:
            return invalid_json(status, cause)
        if not isinstance(event, dict):
            return []
        index = event.get("index")
        index = index if isinstance(index, int) and not isinstance(index, bool) else -1
        match event.get("type"):
            case "message_start":
                self._start(field_of(event.get("message"), "usage"))
            case "content_block_start":
                started = event.get("content_block")
                if isinstance(started, dict) and started.get("type") == "tool_use":
                    self.blocks[index] = _Tool(_text(started.get("id")), _text(started.get("name")))
                elif isinstance(started, dict) and started.get("type") in (
                    "thinking",
                    "redacted_thinking",
                ):
                    self.blocks[index] = dict(started)
            case "content_block_delta":
                delta = event.get("delta")
                return self._delta(index, delta if isinstance(delta, dict) else {})
            case "content_block_stop":
                return self._stop(index)
            case "message_delta":
                self._message_delta(event)
            case "message_stop":
                self.finished = True
            case "error":
                error = error_from_envelope(status, event) or ProviderError(
                    status=status, message="The stream failed"
                )
                return [ErrorPart(error=error)]
            case _:
                pass
        return []

    def _start(self, usage: JsonValue) -> None:
        if not isinstance(usage, dict):
            return
        # Every input token read counts, from the cache or not; the cache counts are its subsets.
        written, read = (
            usage.get("cache_creation_input_tokens"),
            usage.get("cache_read_input_tokens"),
        )
        inputs = _count(usage.get("input_tokens")) + _count(written) + _count(read)
        reported = reported_usage(
            input_tokens=inputs, cached_input_tokens=read, cache_write_input_tokens=written
        )
        self.usage = reported or self.usage

    def _delta(self, index: int, delta: dict[str, JsonValue]) -> list[ModelStreamPart]:
        if delta.get("type") == "text_delta":
            piece = _text(delta.get("text"))
            if piece == "":
                return []
            self.text = True
            return [TextDeltaPart(delta=piece)]
        block = self.blocks.get(index)
        if isinstance(block, _Tool):
            if delta.get("type") == "input_json_delta":
                block.json += _text(delta.get("partial_json"))
        elif block is not None:
            kind = delta.get("type")
            field = {"thinking_delta": "thinking", "signature_delta": "signature"}.get(_text(kind))
            if field is not None:
                block[field] = _text(block.get(field)) + _text(delta.get(field))
        return []

    def _stop(self, index: int) -> list[ModelStreamPart]:
        """Return the parts of a block's stop: a tool call, or a thinking block as provider data."""
        block = self.blocks.pop(index, None)
        if isinstance(block, _Tool):
            self.calls += 1
            return [ToolCall(call_id=block.id, name=block.name, input=block.json or "{}")]
        if block is None:
            return []
        data: JsonValue = {"item": block, "text": self.text, "calls": self.calls}
        return [ProviderDataPart(source=self.source, data=data)]

    def _message_delta(self, event: dict[str, JsonValue]) -> None:
        delta = event.get("delta")
        reason = delta.get("stop_reason") if isinstance(delta, dict) else None
        if isinstance(reason, str):
            self.stop_reason = reason
        output = field_of(event.get("usage"), "output_tokens")
        if not isinstance(output, int) or isinstance(output, bool):
            return
        before = self.usage or ReportedUsage()
        details = field_of(event.get("usage"), "output_tokens_details")
        self.usage = reported_usage(
            input_tokens=before.input_tokens or 0,
            output_tokens=output,
            cached_input_tokens=before.cached_input_tokens,
            cache_write_input_tokens=before.cache_write_input_tokens,
            reasoning_tokens=field_of(details, "thinking_tokens"),
        )

    def end(self) -> list[ModelStreamPart]:
        """Return the part that closes the stream: `finish`, with the stop reason kept as `raw`.

        Without `message_stop` the finish reason is `interrupted`.
        """
        raw = self.stop_reason
        if not self.finished:
            reason = FinishReason(unified="interrupted")
        elif raw is None:
            reason = _OTHER
        else:
            reason = replace(_FINISH.get(raw, _OTHER), raw=raw)
        return [FinishPart(finish_reason=reason, usage=self.usage)]

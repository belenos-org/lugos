# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Local test doubles for the core's tests, as the reference's core tests keep their own."""

from collections.abc import AsyncIterable, AsyncIterator, Callable, Sequence
from typing import TypeVar

from lugos.core import (
    AbortSignal,
    AgentEvent,
    Clock,
    FinishPart,
    FinishReason,
    IdGen,
    Invalid,
    Issue,
    JsonValue,
    ModelRequest,
    ModelStreamPart,
    ReportedUsage,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    Valid,
    Validator,
)

_T = TypeVar("_T")


class ScriptedModel:
    """Each model call consumes one turn of the script; a model call past the script raises."""

    def __init__(
        self, turns: Sequence[Sequence[ModelStreamPart]], id: str = "test:scripted"
    ) -> None:
        """Keep the turns and record every request and its signal."""
        self.id = id
        self.requests: list[ModelRequest] = []
        self.signals: list[AbortSignal] = []
        self._turns = turns

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Yield the next turn's parts."""
        self.requests.append(request)
        self.signals.append(signal)
        if len(self.requests) > len(self._turns):
            raise RuntimeError(f"unscripted model call {len(self.requests)}")
        for part in self._turns[len(self.requests) - 1]:
            yield part


def text_turn(
    deltas: Sequence[str], input_tokens: int = 10, output_tokens: int = 5
) -> list[ModelStreamPart]:
    """Return a text reply streamed in the given deltas, with reported usage."""
    parts: list[ModelStreamPart] = [TextDeltaPart(delta=delta) for delta in deltas]
    usage = ReportedUsage(input_tokens=input_tokens, output_tokens=output_tokens)
    parts.append(FinishPart(finish_reason=FinishReason(unified="stop"), usage=usage))
    return parts


def tool_turn(calls: Sequence[tuple[str, str, str]]) -> list[ModelStreamPart]:
    """Return a model reply that requests the given (call id, name, input) tool calls."""
    parts: list[ModelStreamPart] = [
        ToolCall(call_id=call_id, name=name, input=input) for call_id, name, input in calls
    ]
    usage = ReportedUsage(input_tokens=10, output_tokens=5)
    parts.append(FinishPart(finish_reason=FinishReason(unified="tool-calls"), usage=usage))
    return parts


class SequentialIds(IdGen):
    """Ids `<prefix>1`, `<prefix>2`, …"""

    def __init__(self, prefix: str = "id-") -> None:
        """Start the count at zero."""
        self._prefix = prefix
        self._count = 0

    def next(self) -> str:
        """Return the next id."""
        self._count += 1
        return f"{self._prefix}{self._count}"


class FixedClock(Clock):
    """A clock that returns `start`, then advances by `step` on each reading."""

    def __init__(self, start: int = 0, step: int = 1) -> None:
        """Start at `start`."""
        self._time = start - step
        self._step = step

    def now(self) -> int:
        """Return the next time."""
        self._time += self._step
        return self._time


def tool(
    name: str,
    execute: Callable[[_T, ToolContext], object],
    validate: Validator[_T] | None = None,
) -> Tool[_T]:
    """Return a `read` tool named `name`, described as `The <name> tool.`."""
    return Tool(
        name=name,
        description=f"The {name} tool.",
        input_schema={"type": "object"},
        effect="read",
        execute=execute,
        validate=validate,
    )


def schema(
    check: Callable[[JsonValue], _T | None], message: str, slow: bool = False
) -> Validator[_T]:
    """Return a validator: `check` returns the value, or None to report `message`.

    With `slow`, it answers through an awaitable.
    """

    def answer(value: JsonValue) -> Valid[_T] | Invalid:
        checked = check(value)
        return (
            Invalid(issues=(Issue(message=message),)) if checked is None else Valid(value=checked)
        )

    async def later(value: JsonValue) -> Valid[_T] | Invalid:
        return answer(value)

    return later if slow else answer


async def collect(events: AsyncIterable[AgentEvent]) -> list[AgentEvent]:
    """Return every event of a run."""
    return [event async for event in events]

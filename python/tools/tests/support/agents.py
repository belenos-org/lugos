# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Shorthands the tools' tests share: scripted turns, a tool call run once, an input schema."""

from collections.abc import Sequence
from dataclasses import dataclass

from lugos.core import (
    AbortSignal,
    Budget,
    FinishPart,
    FinishReason,
    JsonValue,
    ModelStreamPart,
    ReportedUsage,
    RunResult,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolResult,
    ToolResultReported,
    Valid,
    define_agent,
)
from lugos.testing import FakeModel, fake_model, sequential_ids
from lugos.tools import ToolInputSchema


def accept(value: JsonValue) -> Valid[JsonValue]:
    """Accept any input as it is."""
    return Valid(value=value)


ANY_OBJECT = ToolInputSchema(schema={"type": "object"}, validate=accept)
"""An input schema that accepts any object, as `z.object({})` does in the reference's tests."""


def call_turn(
    calls: Sequence[tuple[str, str, str]], usage: ReportedUsage | None = None
) -> list[ModelStreamPart]:
    """Return a reply that requests the given (call id, name, input text) tool calls."""
    parts: list[ModelStreamPart] = [
        ToolCall(call_id=call_id, name=name, input=input) for call_id, name, input in calls
    ]
    parts.append(FinishPart(finish_reason=FinishReason(unified="tool-calls"), usage=usage))
    return parts


def text_turn(text: str, usage: ReportedUsage | None = None) -> list[ModelStreamPart]:
    """Return a text reply."""
    return [
        TextDeltaPart(delta=text),
        FinishPart(finish_reason=FinishReason(unified="stop"), usage=usage),
    ]


@dataclass(frozen=True)
class CalledOnce:
    """The tool results of a run, its model and its result."""

    results: list[ToolResult]
    model: FakeModel
    result: RunResult


async def call_once(
    tool: Tool[JsonValue],
    *,
    context: object = None,
    signal: AbortSignal | None = None,
    answer: str | None = "Done.",
) -> CalledOnce:
    """Run `tool` once through an agent, with input `{}`; return what the model received."""
    model = fake_model(
        [
            call_turn([("call-1", tool.name, "{}")]),
            [FinishPart(finish_reason=FinishReason(unified="stop"))]
            if answer is None
            else text_turn(answer),
        ]
    )
    agent = define_agent(
        name="desk",
        model=model,
        tools=[tool],
        budget=Budget(max_steps=3),
        ids=sequential_ids("run-"),
    )
    run = agent.run("Go.", context=context, signal=signal)
    results = [event.result async for event in run if isinstance(event, ToolResultReported)]
    return CalledOnce(results=results, model=model, result=await run.result)


def code_of(output: JsonValue) -> JsonValue:
    """Return the `code` of a tool error's output, or None."""
    return output.get("code") if isinstance(output, dict) else None

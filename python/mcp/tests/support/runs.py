# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The lugos side of the ported scenarios: agents whose scripted model calls the listed tools.

Ported from the reference's `packages/mcp/test/conformance/runs.ts` and `rounds.ts`: a fixed
clock and ids, and a resume that reads the interrupted state back through JSON text only, as a
restarted process would.
"""

import json
from collections.abc import Sequence
from typing import Never

from lugos.core import (
    Agent,
    AgentEvent,
    Approved,
    Budget,
    FinishPart,
    FinishReason,
    JsonValue,
    ModelRequest,
    ModelStreamPart,
    RunHandle,
    RunResult,
    SerializedRunState,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolMessage,
    ToolResult,
    ToolResultReported,
    define_agent,
    part_to_json,
    run_state_from_json,
    run_state_to_json,
    stream_part_from_json,
)
from lugos.testing import FakeModel, fake_model, fixed_clock, sequential_ids


def turns_of(script: JsonValue) -> list[list[ModelStreamPart]]:
    """Read a fixture's scripted turns."""
    assert isinstance(script, list)
    turns: list[list[ModelStreamPart]] = []
    for turn in script:
        assert isinstance(turn, list)
        turns.append([stream_part_from_json(part) for part in turn])
    return turns


def call_turn(*calls: tuple[str, JsonValue]) -> list[ModelStreamPart]:
    """Return a model reply that calls `calls`, in order, with ids `call-1`, `call-2`, and so on."""
    parts: list[ModelStreamPart] = [
        ToolCall(call_id=f"call-{index}", name=name, input=json.dumps(arguments))
        for index, (name, arguments) in enumerate(calls, start=1)
    ]
    return [*parts, FinishPart(finish_reason=FinishReason(unified="tool-calls"))]


def text_turn(text: str) -> list[ModelStreamPart]:
    """Return a model reply that ends the run with `text`."""
    return [TextDeltaPart(delta=text), FinishPart(finish_reason=FinishReason(unified="stop"))]


def scripted_agent(
    tools: Sequence[Tool[Never]],
    script: Sequence[Sequence[ModelStreamPart]],
    *,
    ids: str = "cf-",
    name: str = "assistant",
    max_steps: int = 4,
) -> tuple[Agent, FakeModel]:
    """Return an agent over `tools` whose model follows `script`, with a fixed clock and ids."""
    model = fake_model(script)
    agent = define_agent(
        name=name,
        model=model,
        tools=tools,
        budget=Budget(max_steps=max_steps),
        clock=fixed_clock(0),
        ids=sequential_ids(ids),
    )
    return agent, model


def tool_results_in(request: ModelRequest | None) -> list[JsonValue]:
    """Return the tool results the model received in `request`, in order, as JSON."""
    messages = () if request is None else request.messages
    return [
        part_to_json(part)
        for message in messages
        if isinstance(message, ToolMessage)
        for part in message.content
    ]


def through_json(state: SerializedRunState) -> SerializedRunState:
    """Return the state as a restarted process reads it back: through JSON text only."""
    return run_state_from_json(json.loads(json.dumps(run_state_to_json(state))))


def resume_approved(agent: Agent, state: SerializedRunState, content: JsonValue) -> RunHandle:
    """Resume `state`, after a JSON round trip, approving every pending request with `content`."""
    restored = through_json(state)
    approvals = {request.request_id: Approved(content=content) for request in restored.approvals}
    return agent.run(resume=restored, approvals=approvals)


async def collect(handle: RunHandle) -> tuple[list[AgentEvent], RunResult]:
    """Every event of a run, then its result."""
    events = [event async for event in handle]
    return events, await handle.result


def results_of(events: Sequence[AgentEvent]) -> list[ToolResult]:
    """Return the tool results among a run's events."""
    return [event.result for event in events if isinstance(event, ToolResultReported)]

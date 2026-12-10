# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The lugos side of the A2A tests, the reference's `test/support/runs.ts`.

An agent whose scripted model calls the remote agent's tool, with a fixed clock and ids, and the
resume of its interrupts as a restarted process would resume them, through JSON.
"""

import json
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Never

from lugos.core import (
    Agent,
    Approved,
    Budget,
    FinishPart,
    FinishReason,
    JsonValue,
    ModelRequest,
    ModelStreamPart,
    RunResult,
    SerializedRunState,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolMessage,
    ToolResult,
    define_agent,
    run_state_from_json,
    run_state_to_json,
)
from lugos.testing import FakeModel, fake_model, fixed_clock, sequential_ids


def input_text(value: JsonValue) -> str:
    """Return `value` as `JSON.stringify` writes it."""
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False)


def call_turn(name: str, message: JsonValue) -> list[ModelStreamPart]:
    """Return a model reply that calls the tool `name` once with `{message}`, as `call-1`."""
    return [
        ToolCall(call_id="call-1", name=name, input=input_text({"message": message})),
        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
    ]


def text_turn(text: str) -> list[ModelStreamPart]:
    """Return a model reply that ends the run with `text`."""
    return [TextDeltaPart(delta=text), FinishPart(finish_reason=FinishReason(unified="stop"))]


@dataclass(frozen=True, slots=True, kw_only=True)
class Scripted:
    """An agent and its scripted model."""

    agent: Agent
    model: FakeModel


def scripted_agent(
    tools: Sequence[Tool[Never]], script: Sequence[Sequence[ModelStreamPart]]
) -> Scripted:
    """Return an agent over `tools` whose scripted model follows `script`, fixed clock and ids."""
    model = fake_model(script)
    agent = define_agent(
        name="assistant",
        model=model,
        tools=tools,
        budget=Budget(max_steps=6),
        clock=fixed_clock(0),
        ids=sequential_ids("a2a-"),
    )
    return Scripted(agent=agent, model=model)


def tool_results_in(requests: Sequence[ModelRequest], index: int) -> list[ToolResult]:
    """Return the tool results the model request at `index` carries, none past the last."""
    if index >= len(requests):
        return []
    return [
        part
        for message in requests[index].messages
        if isinstance(message, ToolMessage)
        for part in message.content
    ]


def through_json(state: SerializedRunState) -> SerializedRunState:
    """Return the state as a restarted process reads it back: through JSON text only."""
    return run_state_from_json(json.loads(json.dumps(run_state_to_json(state))))


async def resume_approved(agent: Agent, state: SerializedRunState, content: JsonValue) -> RunResult:
    """Resume `state`, after a JSON round trip, approving every pending request with `content`."""
    restored = through_json(state)
    approvals = {request.request_id: Approved(content=content) for request in restored.approvals}
    return await agent.run(resume=restored, approvals=approvals).result


@dataclass(frozen=True, slots=True, kw_only=True)
class Done:
    """The last result of `until_done`, and the question of every ask."""

    result: RunResult
    asked: list[str]


async def until_done(agent: Agent, input: str, replies: Sequence[str]) -> Done:
    """Run `agent`, resuming it approved with the next of `replies` each time it interrupts."""
    asked: list[str] = []
    result = await agent.run(input).result
    while result.stop_reason == "interrupted" and result.state is not None:
        if len(asked) >= len(replies):
            raise AssertionError("the run asked more often than the test answers")
        reply = replies[len(asked)]
        asked.extend(
            request.elicitation.message if request.elicitation is not None else ""
            for request in result.state.approvals
        )
        result = await resume_approved(agent, result.state, {"reply": reply})
    return Done(result=result, asked=asked)


def keyed(tool: Tool[JsonValue], keys: list[str]) -> Tool[JsonValue]:
    """Return `tool`, recording the idempotency key of each of its calls in `keys`."""

    def execute(input: JsonValue, ctx: ToolContext) -> object:
        keys.append(ctx.idempotency_key)
        return tool.execute(input, ctx)

    return Tool(
        name=tool.name,
        description=tool.description,
        input_schema=tool.input_schema,
        effect=tool.effect,
        execute=execute,
        needs_approval=tool.needs_approval,
    )

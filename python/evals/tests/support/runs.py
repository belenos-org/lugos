# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The runs of the evals fixtures, read from their `setup` (`scripts/conformance/wave2/agents.ts`).

A run is data: the agent's name and budget, the scripted model turns, stub tools whose calls
return a value or an error result, the clock, the id prefix and the input.
"""

from collections.abc import AsyncIterator, Mapping, Sequence
from typing import get_args

from lugos.core import (
    AbortSignal,
    Agent,
    Budget,
    JsonValue,
    ModelRequest,
    ModelStreamPart,
    Tool,
    ToolContext,
    ToolError,
    ToolErrorCode,
    define_agent,
    stream_part_from_json,
)
from lugos.testing import fixed_clock, sequential_ids


def as_object(value: JsonValue) -> Mapping[str, JsonValue]:
    """Narrow a JSON value to an object, or fail the fixture."""
    if not isinstance(value, dict):
        raise AssertionError(f"expected a JSON object, got {value!r}")
    return value


def as_list(value: JsonValue) -> Sequence[JsonValue]:
    """Narrow a JSON value to an array, or fail the fixture."""
    if not isinstance(value, list):
        raise AssertionError(f"expected a JSON array, got {value!r}")
    return value


def as_str(value: JsonValue) -> str:
    """Narrow a JSON value to a string, or fail the fixture."""
    if not isinstance(value, str):
        raise AssertionError(f"expected a JSON string, got {value!r}")
    return value


def as_int(value: JsonValue) -> int:
    """Narrow a JSON value to an integer, or fail the fixture."""
    if isinstance(value, bool) or not isinstance(value, int):
        raise AssertionError(f"expected a JSON integer, got {value!r}")
    return value


class Scripted:
    """A scripted model: each model call yields the next turn; a call past the turns raises."""

    def __init__(self, model_id: str, turns: Sequence[Sequence[ModelStreamPart]]) -> None:
        """Keep the id and the turns."""
        self.id = model_id
        self._turns = turns
        self._calls = 0

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Yield the next turn."""
        self._calls += 1
        if self._calls > len(self._turns):
            raise RuntimeError(f"unscripted model call {self._calls}")
        for part in self._turns[self._calls - 1]:
            yield part


def _stub(tool: Mapping[str, JsonValue]) -> Tool[object]:
    calls = {key: as_object(value) for key, value in as_object(tool["calls"]).items()}

    def execute(_input: object, ctx: ToolContext) -> object:
        call = calls.get(ctx.call_id)
        if call is None:
            raise RuntimeError(f"no outcome for call {ctx.call_id}")
        if "value" in call:
            return call["value"]
        error = as_object(call["error"])
        codes = get_args(ToolErrorCode)
        code = codes[codes.index(as_str(error["code"]))]
        return ToolError(code=code, message=as_str(error["message"]))

    match tool["effect"]:
        case "read" | "write" | "external" as effect:
            pass
        case other:
            raise AssertionError(f"expected an effect, got {other!r}")
    return Tool(
        name=as_str(tool["name"]),
        description=as_str(tool["description"]),
        input_schema=dict(as_object(tool["inputSchema"])),
        effect=effect,
        execute=execute,
    )


def agent_of(setup: Mapping[str, JsonValue]) -> Agent:
    """Return the agent of a run's `setup`."""
    agent = as_object(setup["agent"])
    model = as_object(setup["model"])
    clock = as_object(setup["clock"])
    instructions = agent.get("instructions")
    turns = [
        [stream_part_from_json(part) for part in as_list(turn)] for turn in as_list(model["turns"])
    ]
    return define_agent(
        name=as_str(agent["name"]),
        instructions=None if instructions is None else as_str(instructions),
        model=Scripted(as_str(model["id"]), turns),
        tools=[_stub(as_object(tool)) for tool in as_list(setup["tools"])],
        budget=Budget(max_steps=as_int(as_object(agent["budget"])["maxSteps"])),
        clock=fixed_clock(as_int(clock["start"]), as_int(clock["step"])),
        ids=sequential_ids(as_str(as_object(setup["ids"])["prefix"])),
    )

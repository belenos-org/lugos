# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The scripted runs of the wave-3 fixtures, read from their `setup`.

The vocabulary is `scripts/conformance/wave3/runs.ts`'s.

A run is data: the agent's name, instructions and budget, stub tools whose calls (by call id)
return a value or an error result, the clock, the scripted model's id and turns, the id prefix
and the input. The context fixtures hold no decisions, tool choice or approval.
"""

import inspect
from collections.abc import Mapping, Sequence
from typing import get_args

from lugos.core import (
    Agent,
    Budget,
    ContentPart,
    FilePart,
    ImagePart,
    JsonValue,
    Middleware,
    ModelPort,
    PrepareContext,
    PreparedRequest,
    RunInput,
    TextPart,
    Tool,
    ToolContext,
    ToolError,
    ToolErrorCode,
    define_agent,
    json_text,
    message_to_json,
    part_from_json,
    stream_part_from_json,
    tool_content,
)
from lugos.testing import fake_model, fixed_clock, sequential_ids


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


def request_text(request: PreparedRequest) -> str:
    """Return the reference's `JSON.stringify` of a prepared request."""
    messages: list[JsonValue] = [message_to_json(message) for message in request.messages]
    tools: list[JsonValue] = [
        {"name": s.name, "description": s.description, "inputSchema": s.input_schema}
        for s in request.tools
    ]
    return json_text({"messages": messages, "tools": tools})


def recorded(middleware: Middleware, calls: list[tuple[str, str]]) -> Middleware:
    """Wrap `middleware`'s `prepare_model`, recording each request's text before and after."""
    hook = middleware.prepare_model
    assert hook is not None

    async def prepare(ctx: PrepareContext, request: PreparedRequest) -> PreparedRequest:
        after = hook(ctx, request)
        if inspect.isawaitable(after):
            after = await after
        calls.append((request_text(request), request_text(after)))
        return after

    return Middleware(prepare_model=prepare)


def content_part(value: JsonValue) -> ContentPart:
    """Read a text, image or file part."""
    part = part_from_json(value)
    if not isinstance(part, (TextPart, ImagePart, FilePart)):
        raise AssertionError(f"expected a content part, got {value!r}")
    return part


def run_input(value: JsonValue) -> RunInput:
    """Read a run's input: a text, or its parts (the media fixtures)."""
    if isinstance(value, str):
        return value
    return tuple(content_part(each) for each in as_list(value))


def _stub(tool: Mapping[str, JsonValue]) -> Tool[object]:
    calls = {key: as_object(value) for key, value in as_object(tool["calls"]).items()}

    def execute(_input: object, ctx: ToolContext) -> object:
        call = calls[ctx.call_id]
        if "value" in call:
            return call["value"]
        if "content" in call:
            parts = [content_part(each) for each in as_list(call["content"])]
            return tool_content(parts, call["output"])
        error = as_object(call["error"])
        codes = get_args(ToolErrorCode)
        code = codes[codes.index(as_str(error["code"]))]
        return ToolError(code=code, message=as_str(error["message"]))

    match tool["effect"]:
        case "read" | "write" | "external" as effect:
            pass
        case other:
            raise AssertionError(f"expected an effect, got {other!r}")
    return Tool[object](
        name=as_str(tool["name"]),
        description=as_str(tool["description"]),
        input_schema=dict(as_object(tool["inputSchema"])),
        effect=effect,
        execute=execute,
    )


def agent_of(
    setup: Mapping[str, JsonValue], middleware: Middleware, model_port: ModelPort | None = None
) -> Agent:
    """Return the agent of a run's `setup`, with `middleware` as its only middleware.

    The model is `model_port`, else a fake model of the setup's turns.
    """
    agent = as_object(setup["agent"])
    model = as_object(setup["model"])
    clock = as_object(agent["clock"])
    instructions = agent.get("instructions")
    turns = [
        [stream_part_from_json(part) for part in as_list(turn)] for turn in as_list(model["turns"])
    ]
    return define_agent(
        name=as_str(agent["name"]),
        instructions=None if instructions is None else as_str(instructions),
        model=model_port or fake_model(turns, id=as_str(model["id"])),
        tools=[_stub(as_object(tool)) for tool in as_list(agent["tools"])],
        middleware=[middleware],
        budget=Budget(max_steps=as_int(as_object(agent["budget"])["maxSteps"])),
        clock=fixed_clock(as_int(clock["start"]), as_int(clock["step"])),
        ids=sequential_ids(as_str(as_object(setup["ids"])["prefix"])),
    )

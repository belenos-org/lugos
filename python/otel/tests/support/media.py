# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The scripted runs of `conformance/fixtures/media/` (`scripts/conformance/media/support.ts`).

A run is data: the agent's name, instructions, budget, stub tools and clock, the scripted model's
id and turns, the id prefix and the input, a text or a list of parts. A stub tool's call returns
a value, tool content (`{content, output}`) or an error result.
"""

import json
from collections.abc import Mapping
from pathlib import Path
from typing import get_args

from lugos.core import (
    Agent,
    Budget,
    ContentPart,
    FilePart,
    ImagePart,
    JsonValue,
    RunInput,
    TextPart,
    Tool,
    ToolContext,
    ToolError,
    ToolErrorCode,
    define_agent,
    part_from_json,
    stream_part_from_json,
    tool_content,
)
from lugos.testing import fixed_clock, sequential_ids

from .runs import Scripted, as_int, as_list, as_object, as_str

MEDIA = Path(__file__).resolve().parents[4] / "conformance" / "fixtures" / "media"

PNG_DATA = (
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJ"
    "RU5ErkJggg=="
)
"""A real 1 by 1 PNG, base64-encoded."""
PDF_DATA = "JVBERi0xLjQK"
"""The first bytes of a PDF, base64-encoded."""


def fixture(name: str) -> Mapping[str, JsonValue]:
    """Return a fixture file of `conformance/fixtures/media/`."""
    return as_object(json.loads((MEDIA / name).read_text("utf-8")))


def content_part(value: JsonValue) -> ContentPart:
    """Read a text, image or file part."""
    part = part_from_json(value)
    if not isinstance(part, (TextPart, ImagePart, FilePart)):
        raise AssertionError(f"expected a content part, got {value!r}")
    return part


def run_input(value: JsonValue) -> RunInput:
    """Read a run's input: a text, or its parts."""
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
            return tool_content(
                [content_part(each) for each in as_list(call["content"])], call["output"]
            )
        error = as_object(call["error"])
        codes = get_args(ToolErrorCode)
        return ToolError(
            code=codes[codes.index(as_str(error["code"]))], message=as_str(error["message"])
        )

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


def media_agent(run: Mapping[str, JsonValue]) -> Agent:
    """Return the agent of a media fixture's `run`."""
    agent = as_object(run["agent"])
    model = as_object(run["model"])
    clock = as_object(agent["clock"])
    instructions = agent.get("instructions")
    turns = [
        [stream_part_from_json(part) for part in as_list(turn)] for turn in as_list(model["turns"])
    ]
    return define_agent(
        name=as_str(agent["name"]),
        instructions=None if instructions is None else as_str(instructions),
        model=Scripted(as_str(model["id"]), turns),
        tools=[_stub(as_object(tool)) for tool in as_list(agent["tools"])],
        budget=Budget(max_steps=as_int(as_object(agent["budget"])["maxSteps"])),
        clock=fixed_clock(as_int(clock["start"]), as_int(clock["step"])),
        ids=sequential_ids(as_str(as_object(run["ids"])["prefix"])),
    )

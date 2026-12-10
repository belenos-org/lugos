# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The media digest fixture `conformance/fixtures/media/cache-keys.json` (ADR 0026 §5; ADR 0021 §4).

The wave-3 key rule, `[port id, request]`, over requests holding an inline image, a URL part and
tool content. Each scenario's `setup` is a scripted run, replayed with the Python core through
`cached_model` with the default key over the scripted port and a cache that always misses: each
model call's request text and key must equal the fixture's, byte for byte.
"""

import json
from collections.abc import Mapping
from pathlib import Path

from lugos.core import (
    Budget,
    ContentPart,
    FilePart,
    ImagePart,
    JsonValue,
    RunInput,
    TextPart,
    Tool,
    ToolContext,
    define_agent,
    part_from_json,
    stream_part_from_json,
    tool_content,
)
from lugos.models import cached_model
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock, sequential_ids

from .test_cache_keys import Missing, Recording, as_int, as_list, as_object, as_str

FIXTURE = (
    Path(__file__).resolve().parents[4] / "conformance" / "fixtures" / "media" / "cache-keys.json"
)


def content_part(value: JsonValue) -> ContentPart:
    """Read a text, image or file part."""
    part = part_from_json(value)
    if not isinstance(part, (TextPart, ImagePart, FilePart)):
        raise AssertionError(f"expected a content part, got {value!r}")
    return part


def run_input(value: JsonValue) -> RunInput:
    """Read a run's input: a text, or its parts."""
    return value if isinstance(value, str) else tuple(map(content_part, as_list(value)))


def stub(tool: Mapping[str, JsonValue]) -> Tool[object]:
    """Return a stub tool returning the value or tool content its call id names."""
    calls = {key: as_object(value) for key, value in as_object(tool["calls"]).items()}

    def execute(_input: object, ctx: ToolContext) -> object:
        call = calls[ctx.call_id]
        if "content" in call:
            return tool_content(list(map(content_part, as_list(call["content"]))), call["output"])
        return call["value"]

    return Tool(
        name=as_str(tool["name"]),
        description=as_str(tool["description"]),
        input_schema=dict(as_object(tool["inputSchema"])),
        effect="read",
        execute=execute,
    )


class MediaCacheKeysTest(OfflineAsyncTestCase):
    """The default keys of cached_model over requests with media replay the reference's."""

    async def test_media_cache_keys(self) -> None:
        """FR-PMD23: given media/cache-keys.json, requests holding an inline image, a URL part and
        tool content, when each scenario is replayed with the Python core through cached_model
        with the default key, then each model call's request text and key equal the reference's
        """
        fixture = as_object(json.loads(FIXTURE.read_text("utf-8")))
        scenarios = [as_object(each) for each in as_list(fixture["scenarios"])]
        self.assertEqual(len(scenarios), 3)
        for scenario in scenarios:
            with self.subTest(scenario=scenario["name"]):
                setup = as_object(scenario["setup"])
                agent, model = as_object(setup["agent"]), as_object(setup["model"])
                clock = as_object(agent["clock"])
                turns = [
                    [stream_part_from_json(part) for part in as_list(turn)]
                    for turn in as_list(model["turns"])
                ]
                requests: list[str] = []
                cache = Missing()
                port = Recording(fake_model(turns, id=as_str(model["id"])), requests)
                instructions = agent.get("instructions")
                result = (
                    await define_agent(
                        name=as_str(agent["name"]),
                        instructions=None if instructions is None else as_str(instructions),
                        model=cached_model(port, cache),
                        tools=[stub(as_object(tool)) for tool in as_list(agent["tools"])],
                        budget=Budget(max_steps=as_int(as_object(agent["budget"])["maxSteps"])),
                        clock=fixed_clock(as_int(clock["start"]), as_int(clock["step"])),
                        ids=sequential_ids(as_str(as_object(setup["ids"])["prefix"])),
                    )
                    .run(run_input(setup["input"]))
                    .result
                )
                self.assertEqual(result.stop_reason, "end")
                calls = [as_object(call) for call in as_list(scenario["calls"])]
                self.assertEqual(requests, [as_str(call["request"]) for call in calls])
                self.assertEqual(cache.keys, [as_str(call["key"]) for call in calls])

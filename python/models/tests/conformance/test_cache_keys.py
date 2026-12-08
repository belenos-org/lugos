# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The digest fixture `conformance/fixtures/models/cache-keys.json` (ADR 0021, §3 and §4).

Each scenario's `setup` is a scripted run; it is replayed with the Python core, its agent's model
being `cached_model` with the default key over the scripted port and a cache that always misses.
Each model call's request text (`[port id, request JSON]`) and key must equal the fixture's, byte
for byte, in every scenario: Python keeps the keys of a JSON object in their order, so the
scenario marked `d9` (D-9, Rust only) is exact here too. A setup's `sampling` is what a caller's
port wrapping `cached_model` sets on each request the core builds (the core sets no temperature and
no seed), and its agent's `output` schema accepts any answer as it is.
"""

import json
from collections.abc import AsyncIterator, Mapping, Sequence
from dataclasses import replace
from pathlib import Path
from typing import get_args

from lugos.core import (
    AbortSignal,
    Budget,
    JsonValue,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    NamedTool,
    OutputSchema,
    Tool,
    ToolChoice,
    ToolContext,
    ToolError,
    ToolErrorCode,
    Valid,
    define_agent,
    json_text,
    stream_part_from_json,
)
from lugos.models import cached_model
from lugos.models._domain.request_json import request_json
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock, sequential_ids

FIXTURE = (
    Path(__file__).resolve().parents[4] / "conformance" / "fixtures" / "models" / "cache-keys.json"
)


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


def stub(tool: Mapping[str, JsonValue]) -> Tool[object]:
    """Return a stub tool returning the value or error result its call id names."""
    calls = {key: as_object(value) for key, value in as_object(tool["calls"]).items()}

    def execute(_input: object, ctx: ToolContext) -> object:
        call = calls[ctx.call_id]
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


def tool_choice(value: JsonValue | None) -> ToolChoice | None:
    """Return the agent's tool choice, if the setup names one."""
    match value:
        case None:
            return None
        case "auto" | "none" | "required" as named:
            return named
        case _:
            return NamedTool(name=as_str(as_object(value)["name"]))


def accepted(value: JsonValue) -> Valid[JsonValue]:
    """Accept any answer as it is."""
    return Valid(value=value)


def output(value: JsonValue | None) -> OutputSchema | None:
    """Return the agent's output schema, if the setup names one."""
    if value is None:
        return None
    return OutputSchema(schema=dict(as_object(as_object(value)["schema"])), validate=accepted)


class Sampled:
    """The port `inner`, given each request with the setup's temperature and seed."""

    def __init__(self, inner: ModelPort, sampling: Mapping[str, JsonValue]) -> None:
        """Keep the port and the fields."""
        self.id = inner.id
        self._inner = inner
        temperature, seed = sampling.get("temperature"), sampling.get("seed")
        if isinstance(temperature, bool) or not isinstance(temperature, (int, float, type(None))):
            raise AssertionError(f"expected a temperature, got {temperature!r}")
        self._temperature = None if temperature is None else float(temperature)
        self._seed = None if seed is None else as_int(seed)

    def stream(self, request: ModelRequest, signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
        """Set the fields the setup gives, then stream."""
        if self._temperature is not None:
            request = replace(request, temperature=self._temperature)
        if self._seed is not None:
            request = replace(request, seed=self._seed)
        return self._inner.stream(request, signal)


class Recording:
    """The port `inner`, recording the text the default key hashes for each request it streams."""

    def __init__(self, inner: ModelPort, requests: list[str]) -> None:
        """Keep the port and the list."""
        self.id = inner.id
        self._inner = inner
        self._requests = requests

    def stream(self, request: ModelRequest, signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
        """Record the request text, then stream."""
        self._requests.append(json_text([self.id, request_json(request)]))
        return self._inner.stream(request, signal)


class Missing:
    """A cache that always misses and records the keys it is asked for."""

    def __init__(self) -> None:
        """Start empty."""
        self.keys: list[str] = []

    async def get(self, key: str) -> Sequence[ModelStreamPart] | None:
        """Record the key and miss."""
        self.keys.append(key)
        return None

    async def set(self, key: str, parts: Sequence[ModelStreamPart]) -> None:
        """Store nothing."""


class CacheKeysTest(OfflineAsyncTestCase):
    """The default keys of cached_model replay the reference's."""

    async def test_scenarios(self) -> None:
        """FR-PRT6: given each scenario of models/cache-keys.json, when it is replayed with the
        Python core through cached_model with the default key, then each model call's request text
        and key equal the fixture's byte for byte, the D-9 scenario included
        """
        fixture = as_object(json.loads(FIXTURE.read_text("utf-8")))
        scenarios = as_list(fixture["scenarios"])
        self.assertEqual(len(scenarios), 6)
        for each in scenarios:
            scenario = as_object(each)
            with self.subTest(scenario=scenario["name"]):
                setup = as_object(scenario["setup"])
                agent = as_object(setup["agent"])
                model = as_object(setup["model"])
                budget = as_object(agent["budget"])
                clock = as_object(agent["clock"])
                turns = [
                    [stream_part_from_json(part) for part in as_list(turn)]
                    for turn in as_list(model["turns"])
                ]
                requests: list[str] = []
                cache = Missing()
                port = Recording(fake_model(turns, id=as_str(model["id"])), requests)
                max_output = budget.get("maxOutputTokens")
                instructions = agent.get("instructions")
                sampling = setup.get("sampling")
                cached = cached_model(port, cache)
                model_port = cached if sampling is None else Sampled(cached, as_object(sampling))
                end_on = agent.get("endOn")
                result = (
                    await define_agent(
                        name=as_str(agent["name"]),
                        instructions=None if instructions is None else as_str(instructions),
                        model=model_port,
                        tools=[stub(as_object(tool)) for tool in as_list(agent["tools"])],
                        budget=Budget(
                            max_steps=as_int(budget["maxSteps"]),
                            max_output_tokens=None if max_output is None else as_int(max_output),
                        ),
                        output=output(agent.get("output")),
                        tool_choice=tool_choice(agent.get("toolChoice")),
                        end_on=None if end_on is None else as_str(end_on),
                        clock=fixed_clock(as_int(clock["start"]), as_int(clock["step"])),
                        ids=sequential_ids(as_str(as_object(setup["ids"])["prefix"])),
                    )
                    .run(as_str(setup["input"]))
                    .result
                )
                self.assertEqual(result.stop_reason, "end")
                calls = [as_object(call) for call in as_list(scenario["calls"])]
                self.assertEqual(requests, [as_str(call["request"]) for call in calls])
                self.assertEqual(cache.keys, [as_str(call["key"]) for call in calls])

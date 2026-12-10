# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The input bound with media, against `conformance/fixtures/media/budget.json`."""

import hashlib

from lugos.core import (
    MEDIA_TOKENS,
    Budget,
    JsonValue,
    ModelRequest,
    ModelStreamPart,
    Tool,
    ToolContext,
    ToolSpec,
    define_agent,
    event_to_json,
    message_from_json,
    request_byte_length,
    stream_part_from_json,
    tool_content,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.media import fixture, loose_parts
from ..support.scripted_model import FixedClock, ScriptedModel, SequentialIds

BUDGET = fixture("budget.json")


def obj(value: JsonValue) -> dict[str, JsonValue]:
    """Return `value` as a JSON object."""
    assert isinstance(value, dict)
    return value


def items(value: JsonValue) -> list[JsonValue]:
    """Return `value` as a JSON array."""
    assert isinstance(value, list)
    return value


def integer(value: JsonValue) -> int:
    """Return `value` as an integer."""
    assert isinstance(value, int)
    return value


def request_of(value: JsonValue) -> ModelRequest:
    """Return a fixture's request, whose tool choice is auto and whose format is text."""
    request = obj(value)
    assert request["toolChoice"] == "auto" and request["responseFormat"] == {"type": "text"}
    tools = tuple(
        ToolSpec(
            name=str(tool["name"]),
            description=str(tool["description"]),
            input_schema=obj(tool["inputSchema"]),
        )
        for tool in map(obj, items(request["tools"]))
    )
    messages = tuple(message_from_json(each) for each in items(request["messages"]))
    return ModelRequest(messages=messages, tools=tools)


def payload(value: JsonValue) -> JsonValue:
    """Replace each `{"$payload": name}` by the payload's text, checked by its length and hash."""
    if isinstance(value, list):
        return [payload(each) for each in value]
    if not isinstance(value, dict):
        return value
    if "$payload" in value:
        recipe = obj(obj(BUDGET["payloads"])[str(value["$payload"])])
        text = str(recipe["repeat"]) * integer(recipe["times"])
        assert len(text) == recipe["length"]
        assert hashlib.sha256(text.encode()).hexdigest() == recipe["sha256"]
        return text
    return {key: payload(each) for key, each in value.items()}


def stub(spec: JsonValue) -> Tool[object]:
    """Return a stub tool of the runs vocabulary: each call id gives a value or tool content."""
    tool = obj(spec)
    calls = obj(payload(tool["calls"]))

    def execute(_input: object, ctx: ToolContext) -> object:
        call = obj(calls[ctx.call_id])
        if "content" in call:
            return tool_content(loose_parts(call["content"]), call["output"])
        return call["value"]

    assert tool["effect"] == "read"
    return Tool(
        name=str(tool["name"]),
        description=str(tool["description"]),
        input_schema=obj(tool["inputSchema"]),
        effect="read",
        execute=execute,
    )


class MediaBudgetTest(OfflineAsyncTestCase):
    """Each media part counts media_tokens in the input bound, not its base64 bytes."""

    async def test_lengths_and_runs(self) -> None:
        """FR-PMD5: given the requests of media/budget.json; allowed: max_input_tokens 5,000, one
        inline 1 MB PNG, media_tokens default; refused: the same with media_tokens 6,000, when
        request_byte_length(request, media_tokens=…) is computed and run runs two steps, then
        each byte length equals the reference's for 0, 2,000 and 6,000; the allowed run makes
        both model calls; the refused one stops budget before the first
        """
        self.assertEqual(MEDIA_TOKENS, BUDGET["mediaTokens"])
        for case in map(obj, items(BUDGET["byteLengths"])):
            with self.subTest(str(case["name"])):
                request = request_of(case["request"])
                self.assertEqual(request_byte_length(request), case["byDefault"])
                for each in map(obj, items(case["lengths"])):
                    tokens = integer(each["mediaTokens"])
                    length = request_byte_length(request, media_tokens=tokens)
                    self.assertEqual(length, each["length"])

        runs = items(BUDGET["runs"])
        self.assertEqual(len(runs), 7)
        for case in map(obj, runs):
            with self.subTest(str(case["name"])):
                run = obj(case["run"])
                agent, model, clock = (
                    obj(run["agent"]),
                    obj(run["model"]),
                    obj(obj(run["agent"])["clock"]),
                )
                limits = obj(agent["budget"])
                tokens = limits.get("mediaTokens")
                budget = Budget(
                    max_steps=integer(limits["maxSteps"]),
                    max_input_tokens=integer(limits["maxInputTokens"]),
                    media_tokens=None if tokens is None else integer(tokens),
                )
                turns: list[list[ModelStreamPart]] = [
                    [stream_part_from_json(part) for part in items(turn)]
                    for turn in items(model["turns"])
                ]
                scripted = ScriptedModel(turns, id=str(model["id"]))
                defined = define_agent(
                    name=str(agent["name"]),
                    model=scripted,
                    tools=[stub(each) for each in items(agent["tools"])],
                    budget=budget,
                    clock=FixedClock(integer(clock["start"]), integer(clock["step"])),
                    ids=SequentialIds(str(obj(run["ids"])["prefix"])),
                )
                given = payload(run["input"])
                events = [
                    event
                    async for event in defined.run(
                        given if isinstance(given, str) else loose_parts(given)
                    )
                ]
                self.assertEqual(len(scripted.requests), case["modelCalls"])
                media = MEDIA_TOKENS if tokens is None else integer(tokens)
                self.assertEqual(
                    [request_byte_length(each, media_tokens=media) for each in scripted.requests],
                    case["lengths"],
                )
                self.assertEqual(event_to_json(events[-1]), case["last"])

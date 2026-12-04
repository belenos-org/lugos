# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Runner-agnostic contract suite for `ModelPort` adapters, as the reference's (ADR 0003, §5).

A case raises `AssertionError` naming the broken rule; the cases import no test runner.
"""

import json
import re
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from typing import Literal

from lugos.core import (
    AbortController,
    AbortSignal,
    ErrorPart,
    FinishPart,
    FinishReason,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    NamedTool,
    ProviderDataPart,
    ReportedUsage,
    SystemMessage,
    TextDeltaPart,
    TextPart,
    ToolCall,
    ToolSpec,
    UserMessage,
    stream_part_to_json,
)


@dataclass(frozen=True, slots=True, kw_only=True)
class ModelPortScenario:
    """A fixed model call: the request to send, and a reply that satisfies every case."""

    name: Literal["text reply", "tool-call reply"]
    request: ModelRequest
    """The request; each case sends it with its own signal."""
    reply: tuple[ModelStreamPart, ...]
    """What a scripted port answers, for example `fake_model([scenario.reply])`."""


@dataclass(frozen=True, slots=True, kw_only=True)
class ContractCase:
    """One contract case: register `run` under `name` with any test runner. It raises on failure."""

    name: str
    run: Callable[[], Awaitable[None]]


_SYSTEM = SystemMessage(content="You are a terse assistant.")

model_port_scenarios: tuple[ModelPortScenario, ...] = (
    ModelPortScenario(
        name="text reply",
        request=ModelRequest(
            messages=(
                _SYSTEM,
                UserMessage(content=(TextPart(text="Reply with the single word: pong"),)),
            ),
            max_output_tokens=16,
            temperature=0,
        ),
        reply=(
            TextDeltaPart(delta="pong"),
            FinishPart(
                finish_reason=FinishReason(unified="stop"), usage=ReportedUsage(output_tokens=1)
            ),
        ),
    ),
    ModelPortScenario(
        name="tool-call reply",
        request=ModelRequest(
            messages=(
                _SYSTEM,
                UserMessage(content=(TextPart(text="What is the weather in Paris?"),)),
            ),
            tools=(
                ToolSpec(
                    name="get_weather",
                    description="Returns the current weather in a city.",
                    input_schema={
                        "type": "object",
                        "properties": {"city": {"type": "string"}},
                        "required": ["city"],
                        "additionalProperties": False,
                    },
                ),
            ),
            tool_choice=NamedTool(name="get_weather"),
            max_output_tokens=64,
            temperature=0,
        ),
        # A model that thinks before a tool call returns provider data first (ADR 0012).
        reply=(
            ProviderDataPart(source="fake/fake", data={"thinking": "Paris", "signature": "s"}),
            ToolCall(call_id="call-1", name="get_weather", input='{"city": "Paris"}'),
            FinishPart(finish_reason=FinishReason(unified="tool-calls")),
        ),
    ),
)
"""The fixed scenarios. A provider records its cassettes for exactly these requests."""


def _terminal(part: ModelStreamPart) -> bool:
    return isinstance(part, FinishPart | ErrorPart)


def _describe(parts: Sequence[ModelStreamPart]) -> str:
    return ", ".join(str(stream_part_to_json(part)["type"]) for part in parts)


def _typeof(value: object) -> str:
    """Return what JavaScript's `typeof` gives a JSON value, so that messages match."""
    if isinstance(value, str | bool):
        return "string" if isinstance(value, str) else "boolean"
    return "number" if isinstance(value, int | float) else "object"


async def _collect(
    port: ModelPort, scenario: ModelPortScenario, signal: AbortSignal
) -> list[ModelStreamPart]:
    return [part async for part in port.stream(scenario.request, signal)]


def _scenario(name: str) -> ModelPortScenario:
    return next(scenario for scenario in model_port_scenarios if scenario.name == name)


def model_port_contract(make_port: Callable[[ModelPortScenario], ModelPort]) -> list[ContractCase]:
    """Return the `ModelPort` contract cases.

    `make_port(scenario)` returns a fresh port that answers that scenario's request:
    `fake_model([scenario.reply])`, or a provider over cassettes recorded for `scenario.request`.
    Each case calls it once.
    """

    def ordering(scenario: ModelPortScenario) -> ContractCase:
        async def run() -> None:
            parts = await _collect(make_port(scenario), scenario, AbortController().signal)
            if sum(map(_terminal, parts)) != 1 or not parts or not _terminal(parts[-1]):
                raise AssertionError(
                    f"expected exactly one finish or error part, last; got [{_describe(parts)}]"
                )

        rule = "when the stream completes, its last part is its only finish or error part"
        return ContractCase(name=f"{scenario.name}: {rule}", run=run)

    async def tool_call() -> None:
        scenario = _scenario("tool-call reply")
        parts = await _collect(make_port(scenario), scenario, AbortController().signal)
        calls = [part for part in parts if isinstance(part, ToolCall)]
        if not calls:
            raise AssertionError(f"no tool-call part in [{_describe(parts)}]")
        for call in calls:
            kind = _typeof(call.input)
            if kind != "string":
                raise AssertionError(f"tool-call {call.call_id}: input is {kind}, not a string")

    async def abort() -> None:
        scenario = _scenario("text reply")
        port = make_port(scenario)
        controller = AbortController()
        controller.abort()
        parts: list[ModelStreamPart] = []
        try:
            async for part in port.stream(scenario.request, controller.signal):
                parts.append(part)
        except Exception as error:
            if error is not controller.signal.reason:
                raise AssertionError(f"rejected with {error}, not the signal's reason") from error
            content = [part for part in parts if isinstance(part, TextDeltaPart | ToolCall)]
            if content:
                raise AssertionError(f"yielded [{_describe(content)}] before rejecting") from None
            return
        raise AssertionError(f"completed with [{_describe(parts)}] instead of rejecting")

    async def id() -> None:
        port = make_port(_scenario("text reply"))
        if re.fullmatch(r"[^\s:]+:\S+", port.id) is None:
            raise AssertionError(f"id {json.dumps(port.id)} is not a provider:model string")

    return [
        *(ordering(scenario) for scenario in model_port_scenarios),
        ContractCase(
            name=(
                "tool-call reply: yields a tool-call part whose input is a string, passed through "
                "unmodified"
            ),
            run=tool_call,
        ),
        ContractCase(
            name=(
                "abort: with a signal aborted by abort() before the model call, iteration rejects "
                "with that reason, unwrapped, before any text-delta or tool-call part"
            ),
            run=abort,
        ),
        ContractCase(name="id: is a non-empty provider:model string", run=id),
    ]

# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The seven MCP scenarios, driven as the fixture generator drove the reference.

`scripts/conformance/wave4/mcp.ts` connected with `ids: sequentialIds('conn-')`, ran each
scenario's scripted agent over the listed tools and recorded the exchanges; `replay_scenario`
does the same in Python over a `Replay` of those exchanges, and returns what a test compares.
"""

import asyncio
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Never

from lugos.core import JsonValue, RunResult, Tool
from lugos.mcp import McpConnection, connect_mcp
from lugos.testing import FakeModel, fake_model, sequential_ids

from .checks import Sent, failed_checks, sent_of, verdicts_of
from .exchanges import Replay, requests_of, scenario
from .runs import resume_approved, scripted_agent, tool_results_in, turns_of

NAMES = (
    "tools_call",
    "request-metadata",
    "sep-2322-client-request-state",
    "http-standard-headers",
    "http-custom-headers",
    "http-invalid-tool-headers",
    "json-schema-ref-no-deref",
)


@dataclass(frozen=True, slots=True)
class Replayed:
    """A scenario replayed in Python: the fixture, the transport, the tools and each run."""

    fixture: dict[str, JsonValue]
    replay: Replay
    connection: McpConnection
    runs: list[tuple[RunResult, FakeModel]]

    def listed(self) -> list[JsonValue]:
        """Return what the model sees of the listed tools, in the fixture's form."""
        return [
            {
                "name": tool.name,
                "description": tool.description,
                "inputSchema": tool.input_schema,
                "effect": tool.effect,
            }
            for tool in self.connection.tools
        ]

    def summaries(self) -> list[JsonValue]:
        """Each run's stop reason and the tool results its model's second request received."""
        summaries: list[JsonValue] = []
        for result, model in self.runs:
            second = model.requests[1] if len(model.requests) > 1 else None
            stop = None if result.stop_reason is None else str(result.stop_reason)
            summaries.append({"stopReason": stop, "toolResults": tool_results_in(second)})
        return summaries

    def sent(self) -> list[Sent]:
        """Return the requests Python sent, each with the recorded answer it got."""
        exchanges = self.fixture["exchanges"]
        assert isinstance(exchanges, list)
        return [
            sent_of(request, _response(exchanges, index))
            for index, request in enumerate(self.replay.sent)
        ]

    def recorded(self) -> list[JsonValue]:
        """Return the requests the reference sent."""
        return requests_of(self.fixture["exchanges"])

    def failed_checks(self) -> list[str]:
        """Return the scenario's checks that fail on the requests Python sent."""
        name = self.fixture["scenario"]
        assert isinstance(name, str)
        return failed_checks(self.fixture["checks"], verdicts_of(name, self.sent()))


def _response(exchanges: Sequence[JsonValue], index: int) -> JsonValue:
    exchange = exchanges[index] if index < len(exchanges) else None
    return exchange.get("response") if isinstance(exchange, dict) else None


async def _connect(fixture: dict[str, JsonValue]) -> tuple[Replay, McpConnection]:
    replay = Replay(fixture["exchanges"])
    url = fixture["url"]
    assert isinstance(url, str)
    connection = await connect_mcp(url=url, transport=replay, ids=sequential_ids("conn-"))
    return replay, connection


async def replay_scenario(name: str) -> Replayed:
    """Replay the scenario `name` in Python, as the generator ran it on the reference."""
    fixture = scenario(name)
    replay, connection = await _connect(fixture)
    tools: Sequence[Tool[Never]] = connection.tools
    runs: list[tuple[RunResult, FakeModel]] = []
    script = fixture["script"]
    if name == "sep-2322-client-request-state":
        assert isinstance(script, dict)
        echo = scripted_agent(tools, turns_of(script["echo"]), ids="mr-")
        no_state = scripted_agent(tools, turns_of(script["noState"]), ids="mr-")
        other = scripted_agent(tools, turns_of(script["other"]), ids="mr-")
        echo_asked = await echo[0].run("Echo the state.").result
        no_state_asked = await no_state[0].run("Use no state.").result
        assert echo_asked.state is not None and no_state_asked.state is not None
        content: JsonValue = {"confirmed": True}
        finished = await asyncio.gather(
            resume_approved(echo[0], echo_asked.state, content).result,
            resume_approved(no_state[0], no_state_asked.state, content).result,
            other[0].run("Call the other tools.").result,
        )
        runs = [
            (echo_asked, fake_model([])),
            (no_state_asked, fake_model([])),
            (finished[0], echo[1]),
            (finished[1], no_state[1]),
            (finished[2], other[1]),
        ]
    else:
        agent, model = scripted_agent(tools, turns_of(script))
        runs = [(await agent.run("Use the tools.").result, model)]
    await connection.close()
    return Replayed(fixture=fixture, replay=replay, connection=connection, runs=runs)

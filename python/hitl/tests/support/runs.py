# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Interrupted runs through a real agent, and a clock the test moves, for the hitl tests.

The reference's `packages/hitl/test/support/runs.ts`.
"""

import json
from collections.abc import AsyncIterable, Sequence
from dataclasses import dataclass, field
from typing import Never

from lugos.core import (
    Agent,
    AgentEvent,
    Budget,
    FinishPart,
    FinishReason,
    Interrupted,
    JsonValue,
    ModelStreamPart,
    ReportedUsage,
    RunFinished,
    RunStarted,
    StopReason,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    define_agent,
)
from lugos.testing import fake_model, fixed_clock, sequential_ids


def tool_turn(*names: str) -> list[ModelStreamPart]:
    """Return a reply that calls the named tools, each with the input `{ "to": "<name>" }`."""
    calls: list[ModelStreamPart] = [
        ToolCall(call_id=f"call-{name}-{index + 1}", name=name, input=json.dumps({"to": name}))
        for index, name in enumerate(names)
    ]
    usage = ReportedUsage(input_tokens=10, output_tokens=5)
    return [*calls, FinishPart(finish_reason=FinishReason(unified="tool-calls"), usage=usage)]


def text_turn(text: str) -> list[ModelStreamPart]:
    """Return a final text reply."""
    usage = ReportedUsage(input_tokens=10, output_tokens=2)
    return [
        TextDeltaPart(delta=text),
        FinishPart(finish_reason=FinishReason(unified="stop"), usage=usage),
    ]


def approval_tools(names: Sequence[str], ran: list[str]) -> list[Tool[Never]]:
    """Return tools that need approval; each run of one appends its name to `ran`."""

    def tool(name: str) -> Tool[Never]:
        def execute(_input: JsonValue, _ctx: ToolContext) -> JsonValue:
            ran.append(name)
            return f"{name} done"

        made: Tool[JsonValue] = Tool(
            name=name,
            description=f"Runs {name}.",
            input_schema={"type": "object"},
            effect="external",
            needs_approval=True,
            execute=execute,
        )
        return made

    return [tool(name) for name in names]


def scripted_agent(
    tools: Sequence[Tool[Never]],
    turns: Sequence[Sequence[ModelStreamPart]],
    prefix: str = "id-",
) -> Agent:
    """Return an agent over `tools` whose scripted model plays `turns`, with ids `<prefix>N`."""
    return define_agent(
        name="assistant",
        model=fake_model(turns),
        tools=tools,
        budget=Budget(max_steps=6),
        clock=fixed_clock(0),
        ids=sequential_ids(prefix),
    )


async def collect(events: AsyncIterable[AgentEvent]) -> list[AgentEvent]:
    """Return every event of a run."""
    return [event async for event in events]


def interrupts(events: Sequence[AgentEvent]) -> list[Interrupted]:
    """Return the `interrupt` events among `events`."""
    return [event for event in events if isinstance(event, Interrupted)]


def run_id_of(events: Sequence[AgentEvent]) -> str | None:
    """Return the run id of the run's `run.started` event."""
    return next((event.run_id for event in events if isinstance(event, RunStarted)), None)


def stop_reason_of(events: Sequence[AgentEvent]) -> StopReason | None:
    """Return the stop reason of the run's `run.finished` event."""
    return next((event.stop_reason for event in events if isinstance(event, RunFinished)), None)


@dataclass(frozen=True, slots=True, kw_only=True)
class InterruptedRun:
    """A run interrupted for approval: its events, its interrupts and the tools that ran."""

    events: list[AgentEvent]
    asked: list[Interrupted]
    first: Interrupted
    run_id: str
    ran: list[str] = field(default_factory=lambda: [])


async def interrupted_run(names: Sequence[str], prefix: str = "id-") -> InterruptedRun:
    """Return a run of a fresh agent that calls the named tools at once and is interrupted."""
    ran: list[str] = []
    agent = scripted_agent(approval_tools(names, ran), [tool_turn(*names)], prefix)
    events = await collect(agent.run("Do it."))
    asked = interrupts(events)
    if not asked:
        raise AssertionError("the run was not interrupted")
    first = asked[0]
    return InterruptedRun(
        events=events, asked=asked, first=first, run_id=first.state.run_id, ran=ran
    )


class MovableClock:
    """A clock double that reads the time the test sets."""

    def __init__(self, start: int) -> None:
        """Start at `start`."""
        self.time = start

    def now(self) -> int:
        """Return the time the test set."""
        return self.time

    def set(self, time: int) -> None:
        """Move to `time`."""
        self.time = time

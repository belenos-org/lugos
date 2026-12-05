# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The durable scenario of the reference's kill-point harness, reduced to what the desk tests need.

The publisher agent (search, publish, notify) over a model that answers by the shape of its
request, a save port that dies after a chosen save, and a run consumed in the background. The
reference's harness (`packages/hitl/test/support/kill-points.ts`) also carries a JSON database,
processes and kill points, which the kill-point tests need and these tests do not.
"""

import asyncio
from collections.abc import AsyncIterable, AsyncIterator, Callable, Sequence
from typing import Literal, Never

from lugos.core import (
    AbortSignal,
    Agent,
    AgentEvent,
    Budget,
    Clock,
    Effect,
    FinishPart,
    FinishReason,
    JournalEntry,
    JsonValue,
    ModelRequest,
    ModelStreamPart,
    ReportedUsage,
    Save,
    SavePort,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolMessage,
    define_agent,
)
from lugos.testing import sequential_ids

AGENT = "publisher"
INPUT = "Publish the review and notify the subscribers."
ANSWER = "Published and notified."


class Publisher:
    """Step 1 calls the three tools in one batch; a request ending with tool results is answered."""

    @property
    def id(self) -> str:
        """The model's id."""
        return "test:publisher"

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Stream the reply that fits the request."""
        del signal
        usage = ReportedUsage(input_tokens=10, output_tokens=5)
        if request.messages and isinstance(request.messages[-1], ToolMessage):
            yield TextDeltaPart(delta=ANSWER)
            yield FinishPart(finish_reason=FinishReason(unified="stop"), usage=usage)
            return
        yield ToolCall(call_id="c-search", name="search", input='{"q":"review"}')
        yield ToolCall(call_id="c-publish", name="publish", input='{"id":"review-1"}')
        yield ToolCall(call_id="c-notify", name="notify", input='{"list":"subscribers"}')
        yield FinishPart(finish_reason=FinishReason(unified="tool-calls"), usage=usage)


def _tool(name: str, effect: Effect, approval: bool) -> Tool[Never]:
    def execute(_input: JsonValue, _ctx: ToolContext) -> JsonValue:
        return f"{name} done"

    made: Tool[JsonValue] = Tool(
        name=name,
        description="A scenario tool.",
        input_schema={"type": "object"},
        effect=effect,
        idempotent=name == "notify",
        needs_approval=approval,
        execute=execute,
    )
    return made


def scenario(clock: Clock, publish_needs_approval: bool, prefix: str = "run-") -> Agent:
    """Return the scenario's agent in a fresh process, with run ids `<prefix>N`."""
    return define_agent(
        name=AGENT,
        model=Publisher(),
        tools=[
            _tool("search", "read", False),
            _tool("publish", "write", publish_needs_approval),
            _tool("notify", "external", False),
        ],
        budget=Budget(max_steps=3),
        clock=clock,
        ids=sequential_ids(prefix),
    )


class Dying:
    """A save port that dies once `dies` holds for an applied save: it never answers again.

    `halted` is set when it dies, as a killed process would leave its run.
    """

    def __init__(self, port: SavePort, dies: Callable[[Save], bool]) -> None:
        """Wrap `port`."""
        self._port = port
        self._dies = dies
        self._dead = False
        self.halted = asyncio.Event()

    @property
    def journal(self) -> Sequence[JournalEntry]:
        """The wrapped port's journal."""
        return self._port.journal

    async def save(self, save: Save) -> Literal["ok", "lost"]:
        """Apply the save, unless dead; never answer once dead."""
        if not self._dead:
            result = await self._port.save(save)
            if not self._dies(save):
                return result
            self._dead = True
            self.halted.set()
        await asyncio.Event().wait()
        raise AssertionError("unreachable")


def consume(events: AsyncIterable[AgentEvent]) -> asyncio.Task[list[AgentEvent]]:
    """Run `events` in the background; cancel the task once the test is done with it."""

    async def drain() -> list[AgentEvent]:
        return [event async for event in events]

    return asyncio.create_task(drain())


async def until_halted(port: Dying, task: asyncio.Task[list[AgentEvent]]) -> None:
    """Wait until the port dies or the run ends, then cancel the run."""
    halted = asyncio.create_task(port.halted.wait())
    await asyncio.wait({halted, task}, return_when=asyncio.FIRST_COMPLETED)
    halted.cancel()
    task.cancel()

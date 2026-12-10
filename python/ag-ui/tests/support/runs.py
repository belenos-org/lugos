# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Scripted agents for the AG-UI tests: fixed clocks and ids, offline models, collected events.

The reference's `packages/ag-ui/test/support/runs.ts` and `save-port.ts`.
"""

import asyncio
from collections.abc import AsyncIterable, AsyncIterator, Callable, Sequence
from dataclasses import dataclass, field
from typing import Literal, Never

from lugos.core import (
    UNSET,
    AbortSignal,
    Agent,
    AgentEvent,
    Budget,
    Elicitation,
    ErrorPart,
    FinishPart,
    FinishReason,
    JournalEntry,
    JsonValue,
    LugosError,
    Middleware,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    ReportedUsage,
    RunStarted,
    Save,
    SaveState,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    define_agent,
)
from lugos.testing import FakeModel, fake_model, fixed_clock, sequential_ids

USAGE = ReportedUsage(input_tokens=10, output_tokens=5)


def reply(
    deltas: Sequence[str],
    calls: Sequence[tuple[str, str] | tuple[str, str, str]] = (),
    usage: ReportedUsage | None = USAGE,
) -> list[ModelStreamPart]:
    """Return a reply that streams `deltas`, calls `calls` (id, name and input text), then ends.

    It finishes with `usage`, or with no reported usage when it is None.
    """
    parts: list[ModelStreamPart] = [TextDeltaPart(delta=delta) for delta in deltas]
    for call in calls:
        parts.append(ToolCall(call_id=call[0], name=call[1], input=(*call, "{}")[2]))
    unified = "tool-calls" if calls else "stop"
    parts.append(FinishPart(finish_reason=FinishReason(unified=unified), usage=usage))
    return parts


def failure(message: str, request_sent: bool) -> list[ModelStreamPart]:
    """Return a reply whose model call fails with a `provider_error` of message `message`."""
    error = LugosError("provider_error", message)
    return [ErrorPart(error=error, request_sent=request_sent)]


def tool(
    name: str,
    output: JsonValue | None = None,
    throws: str | None = None,
    effect: Literal["read", "write", "external"] = "read",
    needs_approval: bool = False,
) -> Tool[Never]:
    """Return a tool that returns `output` (`{"ok": true}` by default), or raises `throws`."""

    def execute(_input: JsonValue, _ctx: ToolContext) -> JsonValue:
        if throws is not None:
            raise RuntimeError(throws)
        return {"ok": True} if output is None else output

    made: Tool[JsonValue] = Tool(
        name=name,
        description=f"The {name} tool.",
        input_schema={"type": "object"},
        effect=effect,
        needs_approval=needs_approval,
        execute=execute,
    )
    return made


def acting(
    name: str,
    execute: Callable[[JsonValue, ToolContext], object],
    effect: Literal["read", "write", "external"] = "write",
    needs_approval: bool = True,
) -> Tool[Never]:
    """Return a tool that runs `execute`, by default a `write` tool that needs approval."""
    made: Tool[JsonValue] = Tool(
        name=name,
        description=f"The {name} tool.",
        input_schema={"type": "object"},
        effect=effect,
        needs_approval=needs_approval,
        execute=execute,
    )
    return made


def ask(name: str = "ask") -> Tool[Never]:
    """Return a minimal `ask` tool: it asks its input `{message, requestedSchema}` as is.

    Run again with the user's answer, it returns MCP's `ElicitResult`.
    """

    def elicitation(value: JsonValue) -> Elicitation:
        if isinstance(value, dict):
            message, schema = value.get("message"), value.get("requestedSchema")
            if isinstance(message, str) and isinstance(schema, dict):
                return Elicitation(message=message, requested_schema=schema)
        return Elicitation(message="?", requested_schema={})

    def execute(_input: JsonValue, ctx: ToolContext) -> JsonValue:
        return {"action": "accept", "content": None if ctx.answer is UNSET else ctx.answer}

    made: Tool[JsonValue] = Tool(
        name=name,
        description="Asks the user.",
        input_schema={"type": "object"},
        effect="read",
        elicitation=elicitation,
        execute=execute,
    )
    return made


@dataclass(frozen=True, slots=True, kw_only=True)
class Scripted:
    """An agent over a scripted model, and that model."""

    agent: Agent
    model: FakeModel


def agent_over(
    model: ModelPort,
    *,
    tools: Sequence[Tool[Never]] = (),
    instructions: str | None = None,
    middleware: Sequence[Middleware] = (),
    budget: Budget | None = None,
    end_on: str | None = None,
    stream_text: Literal["live", "held"] | None = None,
) -> Agent:
    """Return an agent `assistant` over `model`, with a fixed clock and sequential ids."""
    return define_agent(
        name="assistant",
        model=model,
        tools=tools,
        instructions=instructions,
        middleware=middleware,
        budget=budget or Budget(max_steps=5),
        clock=fixed_clock(0),
        ids=sequential_ids("lugos-"),
        end_on=end_on,
        stream_text=stream_text,
    )


def scripted(
    script: Sequence[Sequence[ModelStreamPart]],
    *,
    tools: Sequence[Tool[Never]] = (),
    instructions: str | None = None,
    middleware: Sequence[Middleware] = (),
    budget: Budget | None = None,
    end_on: str | None = None,
    stream_text: Literal["live", "held"] | None = None,
) -> Scripted:
    """Return an agent over a scripted model, with a fixed clock and sequential ids."""
    model = fake_model(script)
    agent = agent_over(
        model,
        tools=tools,
        instructions=instructions,
        middleware=middleware,
        budget=budget,
        end_on=end_on,
        stream_text=stream_text,
    )
    return Scripted(agent=agent, model=model)


class UntilAborted:
    """A model that streams one delta, then waits for its signal and raises its reason."""

    def __init__(self, delta: str = "Streaming", abort: Callable[[], None] | None = None) -> None:
        """Stream `delta`; call `abort`, when given, right after it."""
        self.signals: list[AbortSignal] = []
        self._delta = delta
        self._abort = abort

    @property
    def id(self) -> str:
        """The model's id."""
        return "fake:model"

    def stream(self, request: ModelRequest, signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
        """Stream the delta, then wait until the model call is aborted."""
        self.signals.append(signal)
        return self._stream(signal)

    async def _stream(self, signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
        yield TextDeltaPart(delta=self._delta)
        if self._abort is not None:
            self._abort()
        await signal.wait()
        signal.throw_if_aborted()


async def collect(run: AsyncIterable[AgentEvent]) -> list[AgentEvent]:
    """Return every event of a run, in order."""
    return [event async for event in run]


def run_id_of(events: Sequence[AgentEvent]) -> str:
    """Return the lugos run id of the run's `run.started` event."""
    return next(event.run_id for event in events if isinstance(event, RunStarted))


@dataclass(kw_only=True)
class SavePortDouble:
    """A save port that records each save and logs `<name>:<point>`, then `<name>:<point>:done`.

    It answers `ok` after letting pending tasks run, so that a frame written too early shows in
    between.
    """

    name: str
    log: list[str]
    journal: Sequence[JournalEntry] = ()
    saves: list[Save] = field(default_factory=lambda: [])

    async def save(self, save: Save) -> Literal["ok", "lost"]:
        """Record `save` and answer `ok`."""
        self.saves.append(save)
        self.log.append(f"{self.name}:{save.point}")
        for _ in range(5):
            await asyncio.sleep(0)
        self.log.append(f"{self.name}:{save.point}:done")
        return "ok"

    def checkpoint(self, point: str) -> SaveState:
        """Return the state of the first save at `point` that carries one."""
        return next(s for s in self.saves if s.point == point and isinstance(s, SaveState))

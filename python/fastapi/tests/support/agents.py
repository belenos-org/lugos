# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Scripted agents, an approval tool the test holds, and the hooks of one application."""

import asyncio
import json
from collections.abc import AsyncIterator, Sequence
from dataclasses import dataclass, field
from typing import Never

from fastapi import APIRouter
from lugos.ag_ui import AguiApprovals, AguiAssignContext, AguiStart, AguiStartContext
from lugos.core import (
    AbortSignal,
    Agent,
    ApprovalAnswer,
    ApprovalRecord,
    Budget,
    FinishPart,
    FinishReason,
    HttpRequest,
    Interrupted,
    JsonValue,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    define_agent,
)
from lugos.fastapi import lugos_router
from lugos.hitl import RecordOptions, create_approvals, memory_approval_store
from lugos.testing import fake_model, fixed_clock, sequential_ids


def text_turn(text: str) -> list[ModelStreamPart]:
    """Return a final text reply."""
    return [TextDeltaPart(delta=text), FinishPart(finish_reason=FinishReason(unified="stop"))]


def call_turn(name: str) -> list[ModelStreamPart]:
    """Return a reply that calls the tool `name`."""
    return [
        ToolCall(call_id=f"call-{name}", name=name, input="{}"),
        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
    ]


def run_body(run_id: str, text: str = "Hello") -> str:
    """Return the body of a new run."""
    message = {"id": "user-1", "role": "user", "content": text}
    return json.dumps({"threadId": "t1", "runId": run_id, "messages": [message]})


def resume_body(run_id: str, interrupt_id: JsonValue) -> str:
    """Return the body that approves a request."""
    entry = {
        "interruptId": interrupt_id,
        "status": "resolved",
        "payload": {"answer": "approved"},
    }
    return json.dumps({"threadId": "t1", "runId": run_id, "messages": [], "resume": [entry]})


class HangingModel:
    """A model that streams one delta, then waits until its model call is aborted."""

    def __init__(self) -> None:
        """Make the model."""
        self.waiting = asyncio.Event()
        self.aborted = asyncio.Event()

    @property
    def id(self) -> str:
        """The id of the agent's own model, as a per-run model needs."""
        return "fake:model"

    def stream(self, request: ModelRequest, signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
        """Stream the delta, then wait for the signal."""
        return self._stream(signal)

    async def _stream(self, signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
        yield TextDeltaPart(delta="Thinking")
        self.waiting.set()
        await signal.wait()
        self.aborted.set()
        signal.throw_if_aborted()


@dataclass(slots=True)
class Served:
    """The agent `writer` behind the FastAPI router, with what its hooks saw.

    Its tool `publish` needs approval and waits for `gate`, open unless the test closes it. Each
    run takes the next model of `models`.
    """

    log: list[str] = field(default_factory=lambda: [])
    bodies: list[str] = field(default_factory=lambda: [])
    """The run id of each body `start` saw."""
    models: list[ModelPort] = field(default_factory=lambda: [])
    gate: asyncio.Event = field(default_factory=asyncio.Event)
    started: asyncio.Event = field(default_factory=asyncio.Event)

    def __post_init__(self) -> None:
        """Open the gate."""
        self.gate.set()

    def agent(self, name: str = "writer") -> Agent:
        """Return an agent that can publish."""
        return define_agent(
            name=name,
            model=fake_model([]),
            tools=[self._publish()],
            budget=Budget(max_steps=3),
            clock=fixed_clock(0),
            ids=sequential_ids(f"{name}-"),
        )

    def _publish(self) -> Tool[Never]:
        async def execute(_value: JsonValue, _ctx: ToolContext) -> JsonValue:
            self.started.set()
            await self.gate.wait()
            self.log.append("published")
            return "published"

        made: Tool[JsonValue] = Tool(
            name="publish",
            description="Publishes.",
            input_schema={"type": "object"},
            effect="write",
            needs_approval=True,
            execute=execute,
        )
        return made

    def start(self, ctx: AguiStartContext) -> AguiStart:
        """Start or resume with the next model."""
        self.log.append("start")
        self.bodies.append(ctx.body.run_id)
        return AguiStart(input="Publish.", model=self.models.pop(0))

    def approvals(self) -> AguiApprovals:
        """Return the hooks of one caller, who may answer everything."""

        def actor(_request: HttpRequest) -> str:
            self.log.append("actor")
            return "editor"

        def can_answer(_who: str, _record: ApprovalRecord, _answer: ApprovalAnswer) -> bool:
            return True

        def assign(_events: Sequence[Interrupted], _ctx: AguiAssignContext) -> RecordOptions:
            return RecordOptions(assignees=["editor"], ttl_ms=60_000)

        return AguiApprovals(
            desk=create_approvals(store=memory_approval_store(), clock=fixed_clock(0)),
            actor=actor,
            can_answer=can_answer,
            assign=assign,
        )

    def router(self) -> APIRouter:
        """Return the router, with its queue."""
        return lugos_router(
            agents={"writer": self.agent()}, start=self.start, approvals=self.approvals()
        )


def interrupt_of(frames: Sequence[JsonValue]) -> JsonValue:
    """Return the id of the one request a stream ended with."""
    last = frames[-1]
    assert isinstance(last, dict), last
    outcome = last["outcome"]
    assert isinstance(outcome, dict), last
    interrupts = outcome["interrupts"]
    assert isinstance(interrupts, list), last
    first = interrupts[0]
    assert isinstance(first, dict), last
    return first["id"]

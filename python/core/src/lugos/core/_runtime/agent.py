# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Agents and their runs.

This is the tracer of the Python implementation (M15 T5b): a run of one step whose model streams
text and reports its usage. Tools, further steps, hooks, interrupts and the pure state machine come
with the tasks that port them (T6b, T8a, T8b).
"""

from collections.abc import AsyncIterator

from .._domain.budget import Budget
from .._domain.events import (
    AgentEvent,
    RunFinished,
    RunStarted,
    StepStarted,
    TextDelta,
    UsageReported,
)
from .._domain.messages import Message, SystemMessage, TextPart, UserMessage
from .._domain.model_call import FinishPart, ModelRequest, TextDeltaPart
from .._domain.usage import ReportedUsage, Usage
from .._ports.abort import AbortController
from .._ports.clock import IdGen
from .._ports.model import ModelPort
from .ids import random_ids
from .run_handle import RunHandle


class Agent:
    """An immutable agent definition, made by `define_agent`. It holds no run state."""

    def __init__(
        self, name: str, instructions: str | None, model: ModelPort, budget: Budget, ids: IdGen
    ) -> None:
        """Keep the configuration; use `define_agent`."""
        self.name: str = name
        self._instructions: str | None = instructions
        self._model: ModelPort = model
        self._budget: Budget = budget
        self._ids: IdGen = ids

    def run(self, input: str) -> RunHandle:
        """Start a run on `input`; nothing happens until its handle is iterated or awaited."""
        return RunHandle(self._events(input))

    async def _events(self, text: str) -> AsyncIterator[AgentEvent]:
        yield RunStarted(run_id=self._ids.next(), agent=self.name, model=self._model.id)
        messages: list[Message] = []
        if self._instructions is not None:
            messages.append(SystemMessage(content=self._instructions))
        messages.append(UserMessage(content=(TextPart(text=text),)))
        yield StepStarted(step=1)
        message_id = self._ids.next()
        reply = ""
        reported = ReportedUsage()
        async for part in self._model.stream(
            ModelRequest(messages=tuple(messages)), AbortController().signal
        ):
            match part:
                case TextDeltaPart(delta=delta):
                    reply += delta
                    yield TextDelta(message_id=message_id, delta=delta)
                case FinishPart(usage=usage):
                    reported = ReportedUsage() if usage is None else usage
                case _:
                    # Tool calls, provider data and error parts come with the loop (T8a).
                    raise NotImplementedError("the tracer streams text only")
        if reported.input_tokens is None or reported.output_tokens is None:
            raise NotImplementedError("estimating unreported usage comes with T8a")
        yield UsageReported(
            usage=Usage(
                input_tokens=reported.input_tokens,
                output_tokens=reported.output_tokens,
                cached_input_tokens=reported.cached_input_tokens,
                cache_write_input_tokens=reported.cache_write_input_tokens,
                reasoning_tokens=reported.reasoning_tokens,
            )
        )
        yield RunFinished(stop_reason="end", output=reply)


def define_agent(
    *,
    name: str,
    model: ModelPort,
    budget: Budget,
    instructions: str | None = None,
    ids: IdGen | None = None,
) -> Agent:
    """Return an agent. It performs no I/O and starts nothing; `ids` defaults to random UUIDs."""
    return Agent(name, instructions, model, budget, random_ids if ids is None else ids)

# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/acceptance/per-run-model.test.ts
"""A per-run model, for example one holding a personal key (ADR 0005, section 2)."""

from collections.abc import AsyncIterable, Sequence

from lugos.core import (
    AgentEvent,
    Approved,
    Budget,
    Interrupted,
    JsonValue,
    ModelStreamPart,
    RunStarted,
    Tool,
    ToolContext,
    define_agent,
    run_state_from_json,
    run_state_to_json,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.scripted_model import FixedClock, ScriptedModel, SequentialIds, text_turn, tool_turn


def sent(_input: object, _ctx: ToolContext) -> JsonValue:
    """Return `sent`."""
    return "sent"


SEND: Tool[object] = Tool(
    name="send",
    description="Sends.",
    input_schema={"type": "object"},
    effect="external",
    needs_approval=True,
    execute=sent,
)


def model(turns: Sequence[Sequence[ModelStreamPart]]) -> ScriptedModel:
    """Return a scripted model whose id is `a:m`."""
    return ScriptedModel(turns, id="a:m")


async def started(events: AsyncIterable[AgentEvent]) -> tuple[AgentEvent, list[AgentEvent]]:
    """Return a run's first event and all its events."""
    seen = [event async for event in events]
    return seen[0], seen


class PerRunModelTest(OfflineAsyncTestCase):
    """A per-run model."""

    async def test_run_started_model(self) -> None:
        """FR-MD1: given an agent whose model id is a:m, a run with a per-run model of the same id,
        and a resume, when they run, then each run.started carries model: 'a:m'
        """
        agent = define_agent(
            name="a",
            model=model([text_turn(["agent"])]),
            tools=[SEND],
            budget=Budget(max_steps=3),
            clock=FixedClock(),
            ids=SequentialIds(),
        )

        own = await started(agent.run("Hi"))
        per_run = await started(
            agent.run("Send.", model=model([tool_turn([("c1", "send", "{}")])]))
        )
        interrupt = next(event for event in per_run[1] if isinstance(event, Interrupted))
        state = run_state_from_json(run_state_to_json(interrupt.state))
        approvals = {interrupt.request.request_id: Approved()}
        resumed = await started(
            agent.run(resume=state, approvals=approvals, model=model([text_turn(["sent"])]))
        )
        for first, _ in (own, per_run, resumed):
            self.assertIsInstance(first, RunStarted)
            assert isinstance(first, RunStarted)
            self.assertEqual(first.model, "a:m")

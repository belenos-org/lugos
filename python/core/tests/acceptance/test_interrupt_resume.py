# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/acceptance/interrupt-resume.test.ts
"""Interrupt and resume."""

import json
from collections.abc import Sequence
from dataclasses import dataclass

from lugos.core import (
    Agent,
    AgentEvent,
    ApprovalAnswer,
    Approved,
    Budget,
    Denied,
    Interrupted,
    JsonValue,
    ModelStreamPart,
    RunFinished,
    RunResult,
    RunStarted,
    Tool,
    ToolCall,
    ToolContext,
    ToolMessage,
    ToolResult,
    ToolResultReported,
    Usage,
    define_agent,
    event_to_json,
    run_state_from_json,
    run_state_to_json,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.scripted_model import (
    FixedClock,
    ScriptedModel,
    SequentialIds,
    collect,
    text_turn,
    tool_turn,
)

# The approval call comes first, so the result of `look` waits in the state for its turn.
SCRIPT: list[list[ModelStreamPart]] = [
    tool_turn([("c1", "send", '{"to":"ops"}'), ("c2", "look", "{}")]),
    text_turn(["Sent."]),
]


@dataclass
class Setup:
    """A fresh agent whose `send` tool needs approval unless `approved`, with its own records."""

    agent: Agent
    model: ScriptedModel
    executed: list[str]


def setup(turns: Sequence[Sequence[ModelStreamPart]], approved: bool = False) -> Setup:
    """Build the mailer agent."""
    executed: list[str] = []

    def tool(name: str, needs_approval: bool) -> Tool[object]:
        def execute(_input: object, _ctx: ToolContext) -> str:
            executed.append(name)
            return f"{name} done"

        return Tool(
            name=name,
            description=f"The {name} tool.",
            input_schema={"type": "object"},
            effect="external" if name == "send" else "read",
            needs_approval=needs_approval,
            execute=execute,
        )

    model = ScriptedModel(turns)
    agent = define_agent(
        name="mailer",
        model=model,
        tools=[tool("send", not approved), tool("look", False)],
        budget=Budget(max_steps=3),
        clock=FixedClock(),
        ids=SequentialIds("base-" if approved else "run-"),
    )
    return Setup(agent, model, executed)


async def interrupted() -> tuple[Setup, list[AgentEvent], RunResult]:
    """Run the script up to its interrupt."""
    first = setup(SCRIPT)
    run = first.agent.run("Mail ops.")
    events = await collect(run)
    return first, events, await run.result


def normalise(events: Sequence[AgentEvent]) -> JsonValue:
    """Replace each distinct id by the rank of its first appearance."""
    ranks: dict[str, int] = {}

    def walk(value: JsonValue, key: str = "") -> JsonValue:
        if isinstance(value, dict):
            return {name: walk(item, name) for name, item in value.items()}
        if isinstance(value, list):
            return [walk(item) for item in value]
        if key in ("runId", "messageId", "requestId", "callId") and isinstance(value, str):
            return ranks.setdefault(value, len(ranks))
        return value

    return walk([event_to_json(event) for event in events])


def from_result_of(call_id: str, events: Sequence[AgentEvent]) -> list[AgentEvent]:
    """Return the events from the result of `call_id` on."""
    at = next(
        index
        for index, event in enumerate(events)
        if isinstance(event, ToolResultReported) and event.result.call_id == call_id
    )
    return list(events[at:])


async def resume(answer: ApprovalAnswer) -> tuple[Setup, list[AgentEvent], RunResult]:
    """Interrupt the run, then resume its state after a JSON round trip on a new agent."""
    _, events, _ = await interrupted()
    interrupt = next(event for event in events if isinstance(event, Interrupted))
    state = run_state_from_json(json.loads(json.dumps(run_state_to_json(interrupt.state))))
    second = setup(SCRIPT[1:])
    run = second.agent.run(resume=state, approvals={interrupt.request.request_id: answer})
    resumed = await collect(run)
    return second, resumed, await run.result


class InterruptResumeTest(OfflineAsyncTestCase):
    """Interrupt and resume."""

    async def test_interrupt(self) -> None:
        """FR-I1: given a tool with needsApproval: true, called in a batch with a tool that needs
        no approval, when the model calls both, then the other tool runs; the run emits interrupt
        { request, state } and ends with interrupted; the approval tool does not run
        """
        first, events, result = await interrupted()
        self.assertEqual(first.executed, ["look"])
        interrupts = [event for event in events if isinstance(event, Interrupted)]
        self.assertEqual(len(interrupts), 1)
        interrupt = interrupts[0]
        self.assertEqual(
            interrupt.request.call, ToolCall(call_id="c1", name="send", input='{"to":"ops"}')
        )
        state = interrupt.state
        self.assertEqual(
            (state.version, state.run_id, state.step, state.usage),
            (1, "run-1", 1, Usage(input_tokens=10, output_tokens=5)),
        )
        self.assertEqual([call.call_id for call in state.pending_tool_calls], ["c1"])
        self.assertEqual(
            state.tool_results,
            (ToolResult(call_id="c2", name="look", kind="value", output="look done"),),
        )
        self.assertIs(events[-2], interrupt)
        self.assertEqual(events[-1], RunFinished(stop_reason="interrupted"))
        self.assertEqual(result.state, interrupt.state)
        self.assertEqual(len(first.model.requests), 1)

    async def test_resume_approved(self) -> None:
        """FR-I2: given the state is serialized to JSON, then resume runs with approved on a new
        agent instance, when the run resumes, then run.started has the original runId. From the
        approved tool call tool.result onward, the events equal those of a run approved without
        interruption (ids compared after normalisation)
        """
        second, events, result = await resume(Approved())
        self.assertEqual(
            events[0], RunStarted(run_id="run-1", agent="mailer", model="test:scripted")
        )
        self.assertEqual(second.executed, ["send"])

        baseline = setup(SCRIPT, approved=True)
        straight = await collect(baseline.agent.run("Mail ops."))
        self.assertEqual(
            normalise(from_result_of("c1", events)), normalise(from_result_of("c1", straight))
        )
        self.assertEqual(
            [request.messages for request in second.model.requests],
            [request.messages for request in baseline.model.requests[1:]],
        )
        self.assertEqual((result.stop_reason, result.output), ("end", "Sent."))

    async def test_resume_denied(self) -> None:
        """FR-I3: given the same resume with denied, when the run resumes, then a denied result
        goes back to the model
        """
        second, _, result = await resume(Denied())
        self.assertEqual(second.executed, [])
        self.assertEqual(
            second.model.requests[0].messages[-1],
            ToolMessage(
                content=(
                    ToolResult(
                        call_id="c1",
                        name="send",
                        kind="denied",
                        output={"code": "denied", "message": "The approver denied this call."},
                    ),
                    ToolResult(call_id="c2", name="look", kind="value", output="look done"),
                )
            ),
        )
        self.assertEqual(result.stop_reason, "end")

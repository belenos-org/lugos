# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/acceptance/provider-data.test.ts
"""Provider data (ADR 0012, section 1): state a model returned, sent back by the next model call."""

import json
import re
from collections.abc import Sequence
from dataclasses import dataclass, replace

from lugos.core import (
    Agent,
    AgentEvent,
    Approved,
    AssistantMessage,
    Budget,
    Decision,
    FinishPart,
    FinishReason,
    JsonValue,
    Message,
    Middleware,
    ModelRequest,
    ModelStreamPart,
    Proceed,
    ProviderDataPart,
    RunFinished,
    SaveState,
    SerializedRunState,
    StepContext,
    TextDeltaPart,
    TextPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolMessage,
    define_agent,
    event_to_json,
    run_state_from_json,
    run_state_to_json,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.save_port import SavePortDouble
from ..support.scripted_model import (
    FixedClock,
    ScriptedModel,
    SequentialIds,
    collect,
    text_turn,
    tool_turn,
)

Turns = Sequence[Sequence[ModelStreamPart]]

PROVIDER_DATA = ProviderDataPart(source="s/p:m", data={"sig": "x"})

SCRIPT: Turns = [
    [
        PROVIDER_DATA,
        TextDeltaPart(delta="Looking."),
        ToolCall(call_id="c1", name="lookup", input="{}"),
        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
    ],
    text_turn(["Done."]),
]
"""FR-PD1's script: provider data, text and a tool call, then a final text."""

EXPECTED_REPLY = AssistantMessage(
    content=(
        PROVIDER_DATA,
        TextPart(text="Looking."),
        ToolCall(call_id="c1", name="lookup", input="{}"),
    )
)


def logged(name: str, log: list[str], needs_approval: bool = False) -> Tool[object]:
    """Return a tool that logs its name when it runs."""

    def execute(_input: object, _ctx: ToolContext) -> JsonValue:
        log.append(name)
        return f"{name} done"

    return Tool(
        name=name,
        description=f"The {name} tool.",
        input_schema={"type": "object"},
        effect="external" if name == "send" else "read",
        needs_approval=needs_approval,
        execute=execute,
    )


@dataclass
class Setup:
    """An agent, its model and the names of the tools it ran."""

    log: list[str]
    model: ScriptedModel
    agent: Agent


def setup(
    turns: Turns,
    approval: bool = False,
    send_approval: bool = True,
    middleware: Sequence[Middleware] = (),
) -> Setup:
    """Return an agent with `lookup` and `send`; `send` needs approval unless told otherwise."""
    log: list[str] = []
    model = ScriptedModel(turns)
    agent = define_agent(
        name="reader",
        model=model,
        tools=[logged("lookup", log, approval), logged("send", log, send_approval)],
        middleware=middleware,
        budget=Budget(max_steps=4),
        clock=FixedClock(),
        ids=SequentialIds(),
    )
    return Setup(log, model, agent)


def holds_provider_data(events: Sequence[AgentEvent]) -> bool:
    """Whether any event holds the provider data's part, `source` or `data`, even in a string."""
    text = json.dumps([event_to_json(event) for event in events])
    return re.search(r"provider-data|s/p:m|sig", text) is not None


def assistant_of(request: ModelRequest) -> Message | None:
    """Return the first assistant message of a request."""
    return next((m for m in request.messages if isinstance(m, AssistantMessage)), None)


def with_provider_data(state: SerializedRunState) -> SerializedRunState:
    """Return the state's history with the provider data first in its last assistant message."""
    messages = tuple(
        replace(message, content=(PROVIDER_DATA, *message.content))
        if index == len(state.messages) - 1 and isinstance(message, AssistantMessage)
        else message
        for index, message in enumerate(state.messages)
    )
    return run_state_from_json(run_state_to_json(replace(state, messages=messages)))


TEXT_AND_TWO_CALLS: list[ModelStreamPart] = [
    TextDeltaPart(delta="Both."),
    *tool_turn([("c1", "lookup", "{}"), ("c2", "send", "{}")]),
]


def tool_result_ids(request: ModelRequest) -> list[str]:
    """Return the call ids of the tool results of a request."""
    return [
        result.call_id
        for message in request.messages
        if isinstance(message, ToolMessage)
        for result in message.content
    ]


class ProviderDataTest(OfflineAsyncTestCase):
    """Provider data."""

    async def test_history_holds_provider_data(self) -> None:
        """FR-PD1: given a scripted model whose first reply is a provider-data part (source: s/p:m,
        data: { sig: x }), text and a tool call, then a final text, when the agent runs, then the
        second model call history holds the assistant message with the provider-data part first,
        then the text, then the tool call, data deep-equal to what was streamed; no event carries
        it
        """
        run = setup(SCRIPT)
        events = await collect(run.agent.run("Look it up."))
        self.assertEqual(len(run.model.requests), 2)
        self.assertEqual(assistant_of(run.model.requests[1]), EXPECTED_REPLY)
        self.assertFalse(holds_provider_data(events))
        last = events[-1]
        assert isinstance(last, RunFinished)
        self.assertEqual(last.stop_reason, "end")

    async def test_resume_keeps_provider_data(self) -> None:
        """FR-PD2: given the run of FR-PD1 interrupted for approval after the first reply,
        serialized, then resumed in a new agent, when the resumed run makes its next model call,
        then its history holds the same provider-data part, unchanged
        """
        first = await setup(SCRIPT, approval=True).agent.run("Look it up.").result
        self.assertEqual(first.stop_reason, "interrupted")
        assert first.state is not None, "not interrupted"
        state = run_state_from_json(run_state_to_json(first.state))
        approvals = {state.approvals[0].request_id: Approved()}
        second = setup(SCRIPT[1:], approval=True)
        result = await second.agent.run(resume=state, approvals=approvals).result
        self.assertEqual(second.log, ["lookup"])
        self.assertEqual(assistant_of(second.model.requests[0]), EXPECTED_REPLY)
        self.assertEqual((result.stop_reason, result.output), ("end", "Done."))

    async def test_hooks_see_provider_data(self) -> None:
        """FR-PD4: given the run of FR-PD1, when the run ends, then no event holds the provider
        data's data; the first step's afterModel reply and the second step's afterModel
        ctx.messages do hold it
        """
        seen: list[tuple[int, AssistantMessage, tuple[Message, ...]]] = []

        def after_model(ctx: StepContext, reply: AssistantMessage) -> Decision:
            seen.append((ctx.step, reply, ctx.messages))
            return Proceed()

        run = setup(SCRIPT, middleware=[Middleware(after_model=after_model)])
        events = await collect(run.agent.run("Look it up."))
        self.assertFalse(holds_provider_data(events))
        self.assertEqual([step for step, _, _ in seen], [1, 2])
        self.assertEqual(seen[0][1], EXPECTED_REPLY)
        self.assertEqual(
            [message for message in seen[1][2] if isinstance(message, AssistantMessage)],
            [EXPECTED_REPLY],
        )

    async def test_recovery_with_provider_data(self) -> None:
        """FR-PD5: given a history whose assistant message holds a provider-data part before its
        text and two tool calls, when a run resumes from the reply checkpoint, and another resumes
        with the pending batch of that reply, then each recovers exactly the two tool calls, the
        provider-data part neither dropped from the history nor taken as a call; nothing throws
        """
        turns: Turns = [TEXT_AND_TWO_CALLS, text_turn(["Done."])]
        reply = AssistantMessage(
            content=(
                PROVIDER_DATA,
                TextPart(text="Both."),
                ToolCall(call_id="c1", name="lookup", input="{}"),
                ToolCall(call_id="c2", name="send", input="{}"),
            )
        )

        # The reply checkpoint of a durable run whose `send` needs no approval.
        port = SavePortDouble()
        await port.collect(setup(turns, send_approval=False).agent.run("Do both.", durable=port))
        saved = next((r.save for r in port.saves if r.save.point == "reply"), None)
        assert isinstance(saved, SaveState), "no reply checkpoint"
        recovering = setup([text_turn(["Done."])], send_approval=False)
        recovered = await recovering.agent.run(
            resume=with_provider_data(saved.state), durable=SavePortDouble()
        ).result
        self.assertEqual(sorted(recovering.log), ["lookup", "send"])
        self.assertEqual(assistant_of(recovering.model.requests[0]), reply)
        self.assertEqual(tool_result_ids(recovering.model.requests[0]), ["c1", "c2"])
        self.assertEqual((recovered.stop_reason, recovered.output), ("end", "Done."))

        # The pending batch of an interrupt: `lookup` ran, `send` waits for approval.
        first = await setup(turns).agent.run("Do both.").result
        assert first.state is not None, "not interrupted"
        state = with_provider_data(first.state)
        approvals = {state.approvals[0].request_id: Approved()}
        resumed = setup([text_turn(["Done."])])
        result = await resumed.agent.run(resume=state, approvals=approvals).result
        self.assertEqual(resumed.log, ["send"])
        self.assertEqual(assistant_of(resumed.model.requests[0]), reply)
        self.assertEqual(tool_result_ids(resumed.model.requests[0]), ["c1", "c2"])
        self.assertEqual((result.stop_reason, result.output), ("end", "Done."))

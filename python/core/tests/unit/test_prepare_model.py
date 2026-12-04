# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/unit/prepare-model.test.ts
"""The `prepare-model` command and the `prepared` input of the pure state machine (M13, ADR 0016,
section 2): `transition` stays pure, and an agent without a preparing middleware is unchanged.
"""

from collections.abc import Sequence

from lugos.core import (
    AgentEvent,
    AssistantMessage,
    FinishPart,
    FinishReason,
    HookName,
    Proceed,
    ReportedUsage,
    Returned,
    RunFinished,
    StepStarted,
    SystemMessage,
    TextDeltaPart,
    TextPart,
    ToolCall,
    ToolMessage,
    ToolResult,
    UserMessage,
)
from lugos.core._domain.budget import Budget
from lugos.core._domain.model_call import ModelRequest, PreparedRequest, ToolSpec
from lugos.core._domain.transition import (
    CallModel,
    Command,
    ConsultAfterModel,
    ConsultAfterTool,
    ConsultBeforeModel,
    ConsultBeforeTool,
    Decided,
    Emit,
    LoopInput,
    ModelEnded,
    ModelPart,
    Persist,
    Prepared,
    PrepareModel,
    RunState,
    RunTools,
    Saved,
    Setup,
    Start,
    ToolSettled,
    Transition,
    initial_run_state,
    transition,
)
from lugos.testing import OfflineTestCase

SYSTEM = SystemMessage(content="Answer.")
USER = UserMessage(content=(TextPart(text="Hi"),))
LOOK = ToolSpec(name="look", description="Looks.", input_schema={"type": "object"})
START = Start(run_id="r", at=7, model="m")
PROCEED = Decided(consult=ConsultBeforeModel(step=1), decision=Proceed())
HOOKS: tuple[HookName, ...] = ("beforeModel", "afterModel", "beforeTool", "afterTool")
SEEN = Returned(value="seen")


def kinds(commands: Sequence[Command]) -> list[str]:
    """Return the type of each command, the event's for an emit."""
    return [
        type(command.event).__name__ if isinstance(command, Emit) else type(command).__name__
        for command in commands
    ]


def settle(state: RunState, input: LoopInput) -> Transition:
    """Apply the saves at once, as a run without a store does, and return every command."""
    next = transition(state, input)
    commands = list(next.commands)
    while next.commands and isinstance(next.commands[-1], Persist):
        next = transition(next.state, Saved())
        commands.extend(next.commands)
    return Transition(state=next.state, commands=tuple(commands))


def usage(input_tokens: int, output_tokens: int) -> ReportedUsage:
    """Return reported usage, as the scripted model reports it."""
    return ReportedUsage(input_tokens=input_tokens, output_tokens=output_tokens)


def drive(
    state: RunState, turns: Sequence[Sequence[ModelPart]]
) -> tuple[list[ModelRequest], list[AgentEvent], list[Command]]:
    """Run `state` to its end as a shell does, with middleware whose four decision hooks proceed,
    a model scripted by `turns` and a `read` tool that returns 'seen'. Return the model requests,
    the events and every command.
    """
    requests: list[ModelRequest] = []
    events: list[AgentEvent] = []
    commands: list[Command] = []
    inputs: list[LoopInput] = [START]
    while inputs:
        next = transition(state, inputs.pop(0))
        state = next.state
        commands.extend(next.commands)
        for command in next.commands:
            match command:
                case Persist():
                    inputs.append(Saved())
                case Emit(event=event):
                    events.append(event)
                case (
                    ConsultBeforeModel()
                    | ConsultAfterModel()
                    | ConsultBeforeTool()
                    | ConsultAfterTool()
                ):
                    inputs.append(Decided(consult=command, decision=Proceed()))
                case CallModel(request=request):
                    requests.append(request)
                    inputs.extend([*turns[len(requests) - 1], ModelEnded()])
                case RunTools(calls=calls):
                    settled = (ToolSettled(index=call.index, outcome=SEEN) for call in calls)
                    inputs.extend(settled)
                case _:
                    raise AssertionError(f"unexpected command {command}")
    return requests, events, commands


class PrepareModelTest(OfflineTestCase):
    """the prepare-model command"""

    def test_no_preparing_middleware(self) -> None:
        """FR-CTX3: given an agent whose middleware implements only the four decision hooks, when
        a run is made, then no prepare-model command is issued, and every request deep-equals the
        request of the same run at 5fedb32
        """
        setup = Setup(budget=Budget(max_steps=1), tools=(LOOK,), hooks=HOOKS)
        decided = settle(initial_run_state("a", [SYSTEM, USER], setup), START)
        next = settle(decided.state, PROCEED)
        self.assertEqual(
            kinds([*decided.commands, *next.commands]),
            ["Persist", "RunStarted", "ConsultBeforeModel", "Persist", "StepStarted", "CallModel"],
        )

        # The run of the reference test, through transition alone: the agent's runtime is ported
        # in T8a and T8b. Its middleware proceeds on the four hooks; its tool returns 'seen'.
        first = (SYSTEM, UserMessage(content=(TextPart(text="Look."),)))
        tool_turn = [
            ModelPart(message_id="id-2", part=ToolCall(call_id="c1", name="look", input="{}")),
            ModelPart(
                message_id="id-2",
                part=FinishPart(
                    finish_reason=FinishReason(unified="tool-calls"), usage=usage(10, 5)
                ),
            ),
        ]
        text_turn = [
            ModelPart(message_id="id-3", part=TextDeltaPart(delta="Done.")),
            ModelPart(
                message_id="id-3",
                part=FinishPart(finish_reason=FinishReason(unified="stop"), usage=usage(10, 5)),
            ),
        ]
        setup = Setup(budget=Budget(max_steps=2, max_output_tokens=100), tools=(LOOK,), hooks=HOOKS)
        requests, events, commands = drive(
            initial_run_state("decider", first, setup), [tool_turn, text_turn]
        )
        self.assertNotIn("PrepareModel", kinds(commands))

        # The requests of this run at 5fedb32.
        reply = AssistantMessage(content=(ToolCall(call_id="c1", name="look", input="{}"),))
        results = ToolMessage(
            content=(ToolResult(call_id="c1", name="look", kind="value", output="seen"),)
        )
        self.assertEqual(
            requests,
            [
                ModelRequest(messages=first, tools=(LOOK,), max_output_tokens=100),
                ModelRequest(
                    messages=(*first, reply, results), tools=(LOOK,), max_output_tokens=95
                ),
            ],
        )
        self.assertEqual(events[-1], RunFinished(stop_reason="end", output="Done."))

    def test_prepared_input(self) -> None:
        """FR-CTX31: given transition() given one state and one prepared input twice, then a state
        whose agent has a preparing middleware at the start of a step, when it is called, then the
        two results are deep-equal, and the second issues one prepare-model command and no other
        command or event
        """
        setup = Setup(
            budget=Budget(max_steps=2), tools=(LOOK,), hooks=("beforeModel",), prepares=True
        )
        preparing = initial_run_state("a", [SYSTEM, USER], setup)
        started = settle(preparing, START)
        self.assertEqual(kinds(started.commands), ["Persist", "RunStarted", "ConsultBeforeModel"])

        at_step = transition(started.state, PROCEED)
        self.assertEqual(
            at_step.commands,
            (
                PrepareModel(
                    step=1, request=PreparedRequest(messages=(SYSTEM, USER), tools=(LOOK,))
                ),
            ),
        )
        self.assertEqual(at_step.state.step, 0)

        extra = UserMessage(content=(TextPart(text="Recall."),))
        input = Prepared(request=PreparedRequest(messages=(SYSTEM, extra, USER), tools=()))
        once = transition(at_step.state, input)
        twice = transition(at_step.state, input)
        self.assertEqual(once, twice)
        # The prepared request is sent once the model save point is applied; the state keeps the
        # untransformed transcript.
        applied = transition(once.state, Saved())
        self.assertEqual(
            applied.commands,
            (
                Emit(event=StepStarted(step=1)),
                CallModel(request=ModelRequest(messages=(SYSTEM, extra, USER), tools=())),
            ),
        )
        self.assertEqual(applied.state.messages, (SYSTEM, USER))

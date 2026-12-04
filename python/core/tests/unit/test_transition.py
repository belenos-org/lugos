# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/unit/transition.test.ts
"""`transition`, the pure state machine, on a model call that fails."""

from collections.abc import Sequence

from lugos.core import (
    FinishPart,
    FinishReason,
    ReportedUsage,
    RunFailed,
    SerializableError,
    TextPart,
    Usage,
    UsageReported,
    UserMessage,
)
from lugos.core._domain.budget import Budget
from lugos.core._domain.model_call import ErrorPart, ToolSpec
from lugos.core._domain.transition import (
    Command,
    Emit,
    Failed,
    LoopInput,
    ModelEnded,
    ModelPart,
    Persist,
    RunState,
    Saved,
    Setup,
    Start,
    Transition,
    initial_run_state,
    transition,
)
from lugos.testing import OfflineTestCase


def settled(state: RunState, input: LoopInput) -> Transition:
    """`transition` as a run without a store sees it: each save is answered at once, as the shell
    does, and leaves the command list. The save points are tested through the save port.
    """
    next = transition(state, input)
    commands: list[Command] = []
    while True:
        commands.extend(command for command in next.commands if not isinstance(command, Persist))
        if not next.commands or not isinstance(next.commands[-1], Persist):
            return Transition(state=next.state, commands=tuple(commands))
        next = transition(next.state, Saved())


USER = UserMessage(content=(TextPart(text="Hi"),))
LOOK = ToolSpec(name="look", description="Looks.", input_schema={"type": "object"})
# The reference's requestByteLength of { messages: [user], tools: [look], toolChoice: 'auto',
# responseFormat: { type: 'text' } }, computed by the reference.
REQUEST_BYTES = 204


def started() -> Transition:
    """Return a run of one step, started, its model call sent."""
    setup = Setup(budget=Budget(max_steps=1), tools=(LOOK,), hooks=())
    return settled(initial_run_state("a", [USER], setup), Start(run_id="r", at=7, model="m"))


def kinds(commands: Sequence[Command]) -> list[str]:
    """Return the type of each command, the event's for an emit."""
    return [
        type(command.event).__name__ if isinstance(command, Emit) else type(command).__name__
        for command in commands
    ]


def feed(state: RunState, inputs: Sequence[LoopInput]) -> Transition:
    """Feed the inputs in turn; return the last state and every command."""
    commands: list[Command] = []
    for input in inputs:
        next = settled(state, input)
        state = next.state
        commands.extend(next.commands)
    return Transition(state=state, commands=tuple(commands))


class TransitionTest(OfflineTestCase):
    """transition"""

    def test_failed_model_call(self) -> None:
        """charges a model call that fails after it was sent, then ends with run.error and ignores
        later inputs
        """  # noqa: D403 - the reference title, verbatim, starts in lower case
        # Guards an invariant no public seam shows: once a run has ended, a later input (here a
        # model-ended after a failure) changes nothing.
        worst_case = Usage(input_tokens=REQUEST_BYTES, output_tokens=0, estimated=True)
        from_part = feed(
            started().state,
            [ModelPart(message_id="m", part=ErrorPart(error=TypeError("bad")))],
        )
        self.assertEqual(
            from_part.commands,
            (
                Emit(event=UsageReported(usage=worst_case)),
                Emit(event=RunFailed(error=SerializableError(name="TypeError", message="bad"))),
            ),
        )
        self.assertEqual(from_part.state.usage, worst_case)
        error = SerializableError(name="ProviderError", message="down", code="503")
        failed = feed(started().state, [Failed(error=error), ModelEnded()])
        self.assertEqual(
            failed.commands,
            (Emit(event=UsageReported(usage=worst_case)), Emit(event=RunFailed(error=error))),
        )
        self.assertEqual(failed.state.status, "finished")

        # Usage reported before the failure is charged as reported.
        finish = FinishPart(
            finish_reason=FinishReason(unified="stop"),
            usage=ReportedUsage(input_tokens=4, output_tokens=2),
        )
        reported = feed(
            started().state, [ModelPart(message_id="m", part=finish), Failed(error=error)]
        )
        self.assertEqual(kinds(reported.commands), ["UsageReported", "RunFailed"])
        self.assertEqual(reported.state.usage, Usage(input_tokens=4, output_tokens=2))

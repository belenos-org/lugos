# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/unit/unsaved-usage.test.ts
"""Usage held behind a save that fails or is fenced out (M16, ADR 0020 §3 as amended in T2).

A failed save still reports the usage its execution charged; a lost one leaves it to the execution
that continues from the record, which charges it once (FR-CTX30). The reference's
`core/test/unit/unsaved-usage.test.ts`, written during the pin window (FR-FU5).
"""

from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace

from lugos.core import (
    AgentEvent,
    AssistantMessage,
    Budget,
    CheckpointPoint,
    JournalEntry,
    Message,
    PartialUsage,
    Returned,
    RunFailed,
    RunResult,
    Save,
    TextPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolSpec,
    Usage,
    UsageReported,
    UserMessage,
    add_usage,
    define_agent,
    event_to_json,
)
from lugos.core._domain.transition import (
    Emit,
    LeaseLost,
    Recovering,
    RunState,
    Setup,
    Start,
    StoreFailed,
    initial_run_state,
    transition,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.save_port import SaveAnswer, SavePortDouble
from ..support.scripted_model import FixedClock, ScriptedModel, SequentialIds, text_turn, tool_turn

ZERO = Usage(input_tokens=0, output_tokens=0)
TOOL_USAGE = Usage(input_tokens=5, output_tokens=3)
MODEL_USAGE = Usage(input_tokens=10, output_tokens=5)


def usage_of(events: Sequence[AgentEvent]) -> list[Usage]:
    """Return the usages the events carry."""
    return [event.usage for event in events if isinstance(event, UsageReported)]


def total(usages: Sequence[Usage]) -> Usage:
    """Return the sum of `usages`."""
    summed = ZERO
    for usage in usages:
        summed = add_usage(summed, usage)
    return summed


def kinds(events: Sequence[AgentEvent]) -> list[str]:
    """Return the type of each event."""
    return [str(event_to_json(event)["type"]) for event in events]


def code_of(event: AgentEvent) -> str | None:
    """Return the error code of a `run.error`."""
    return event.error.code if isinstance(event, RunFailed) else None


def write_execute(_input: object, ctx: ToolContext) -> object:
    """Report `TOOL_USAGE`, then return."""
    if ctx.report_usage is not None:
        ctx.report_usage(PartialUsage(input_tokens=5, output_tokens=3))
    return "written"


WRITE: Tool[object] = Tool(
    name="write",
    description="Writes.",
    input_schema={"type": "object"},
    effect="write",
    execute=write_execute,
)


@dataclass
class Ran:
    """A durable run's events, result and saves."""

    events: list[AgentEvent]
    result: RunResult
    saves: list[Save]


async def failing_at(pick: Callable[[Save], bool], answer: SaveAnswer) -> Ran:
    """Run the writer durably; the first save that `pick` matches gets `answer`, the others ok."""
    failed = -1

    def answer_save(save: Save, index: int) -> SaveAnswer:
        nonlocal failed
        if failed < 0 and pick(save):
            failed = index
        return answer if failed == index else "ok"

    port = SavePortDouble(answer=answer_save)
    agent = define_agent(
        name="writer",
        model=ScriptedModel([tool_turn([("c1", "write", "{}")]), text_turn(["Done."], 20, 7)]),
        tools=[WRITE],
        budget=Budget(max_steps=3),
        clock=FixedClock(),
        ids=SequentialIds(),
    )
    run = agent.run("Write.", durable=port)
    events = await port.collect(run)
    return Ran(events, await run.result, [recorded.save for recorded in port.saves])


class UnsavedUsageTest(OfflineAsyncTestCase):
    """Usage held behind a failed save."""

    async def test_failed_settle_save(self) -> None:
        """FR-FU4: given a durable run whose write tool reports usage and whose settle save is
        rejected, throws or is answered lost, when the execution ends, then a failed save gives the
        held run.started, the held usage in order, then run.error run_store_failed, with no tool
        result, model call or further save, and the usage events sum to RunResult.usage; a lost save
        gives run.error lease_lost without the held usage, as before
        """
        for answer in ("reject", "throw"):
            with self.subTest(answer=answer):
                failed = await failing_at(lambda save: save.point == "settle", answer)
                self.assertEqual(
                    kinds(failed.events),
                    ["run.started", "step.started", "usage", "tool.call", "usage", "run.error"],
                )
                self.assertEqual(code_of(failed.events[-1]), "run_store_failed")
                self.assertEqual(usage_of(failed.events), [MODEL_USAGE, TOOL_USAGE])
                self.assertEqual(failed.result.usage, total(usage_of(failed.events)))
                self.assertEqual(failed.saves[-1].point, "settle")

        lost = await failing_at(lambda save: save.point == "settle", "lost")
        self.assertEqual(
            kinds(lost.events), ["run.started", "step.started", "usage", "tool.call", "run.error"]
        )
        self.assertEqual(code_of(lost.events[-1]), "lease_lost")
        self.assertEqual(lost.result.usage, MODEL_USAGE)

    async def test_failed_created_save_of_a_recovery(self) -> None:
        """FR-FU4: given the transition of a recovery whose created save holds a journaled tool
        usage and a recovery from the model checkpoint whose created save holds the lost model
        call's charge, when the save fails, then the usage events it emits sum to what the
        execution added to its state's usage; when the save is lost, it emits run.started and
        run.error only
        """
        user = UserMessage(content=(TextPart(text="Write."),))
        reply = AssistantMessage(content=(ToolCall(call_id="c1", name="write", input="{}"),))
        spec = ToolSpec(name="write", description="Writes.", input_schema={"type": "object"})
        journal = (
            JournalEntry(
                key="r:1:0",
                outcome=Returned(
                    value="written", usage=PartialUsage(input_tokens=5, output_tokens=3)
                ),
            ),
        )

        def restored(messages: list[Message], step: int) -> RunState:
            setup = Setup(budget=Budget(max_steps=3), tools=(spec,))
            state = initial_run_state("writer", messages, setup)
            return replace(state, step=step, usage=MODEL_USAGE, journal=journal)

        cases: tuple[tuple[RunState, CheckpointPoint], ...] = (
            (restored([user, reply], 1), "reply"),
            (restored([user], 1), "model"),
        )
        for state, point in cases:
            with self.subTest(point=point):
                recovering = Recovering(point=point, message_id="m2")
                started = transition(
                    state, Start(run_id="r", at=0, model="m", recovering=recovering)
                )
                self.assertEqual([type(each).__name__ for each in started.commands], ["Persist"])
                failed = transition(started.state, StoreFailed(message="down"))
                events = [each.event for each in failed.commands if isinstance(each, Emit)]
                self.assertEqual(kinds(events), ["run.started", "usage", "run.error"])
                self.assertEqual(
                    add_usage(state.usage, total(usage_of(events))), failed.state.usage
                )
                self.assertEqual(failed.state.after, ())

                lost = transition(started.state, LeaseLost())
                lost_kinds = [
                    str(event_to_json(each.event)["type"]) if isinstance(each, Emit) else ""
                    for each in lost.commands
                ]
                self.assertEqual(lost_kinds, ["run.started", "run.error"])

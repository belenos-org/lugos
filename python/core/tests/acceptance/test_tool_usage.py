# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/acceptance/tool-usage.test.ts
"""Usage reported by a tool (M13, ADR 0016, section 6).

`ctx.report_usage` is charged when the tool call settles, journaled with its outcome and charged
exactly once across a recovery.
"""

import json
from collections.abc import Callable, Sequence
from dataclasses import dataclass

from lugos.core import (
    Agent,
    AgentEvent,
    Budget,
    Decision,
    Effect,
    Elicitation,
    JournalEntry,
    Middleware,
    ModelStreamPart,
    PartialUsage,
    Proceed,
    RunFinished,
    RunResult,
    Save,
    SaveEntry,
    SaveState,
    SerializedRunState,
    StepContext,
    Tool,
    ToolContext,
    ToolElicitation,
    Usage,
    UsageReported,
    define_agent,
    event_to_json,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.save_port import SaveAnswer, SavePortDouble
from ..support.scripted_model import (
    FixedClock,
    ScriptedModel,
    SequentialIds,
    collect,
    text_turn,
    tool_turn,
)

MODEL_USAGE = Usage(input_tokens=10, output_tokens=5)
ANSWER_USAGE = Usage(input_tokens=20, output_tokens=7)


def usage_of(events: Sequence[AgentEvent]) -> list[Usage]:
    """Return the usages the events carry."""
    return [event.usage for event in events if isinstance(event, UsageReported)]


def kinds(events: Sequence[AgentEvent]) -> list[str]:
    """Return the type of each event."""
    return [str(event_to_json(event)["type"]) for event in events]


def work(
    execute: Callable[[object, ToolContext], object],
    effect: Effect = "read",
    needs_approval: bool | Callable[[object, ToolContext], bool] = False,
) -> Tool[object]:
    """Return a tool named `work` whose `execute` is given."""
    return Tool(
        name="work",
        description="Works.",
        input_schema={"type": "object"},
        effect=effect,
        execute=execute,
        needs_approval=needs_approval,
    )


@dataclass
class Ran:
    """A run's model, events and result."""

    model: ScriptedModel
    events: list[AgentEvent]
    result: RunResult


async def run_with(
    tool: Tool[object],
    middleware: Sequence[Middleware] = (),
    max_output_tokens: int | None = None,
) -> Ran:
    """Run an agent over `tool` whose model calls it once, then answers."""
    model = ScriptedModel([tool_turn([("c1", "work", "{}")]), text_turn(["Done."], 20, 7)])
    agent = define_agent(
        name="worker",
        model=model,
        tools=[tool],
        middleware=middleware,
        budget=Budget(max_steps=3, max_output_tokens=max_output_tokens),
        clock=FixedClock(),
        ids=SequentialIds(),
    )
    run = agent.run("Work.")
    events = await collect(run)
    return Ran(model, events, await run.result)


def report(ctx: ToolContext, usage: PartialUsage) -> None:
    """Report `usage` through the context's reporter, if any."""
    if ctx.report_usage is not None:
        ctx.report_usage(usage)


class ToolUsageTest(OfflineAsyncTestCase):
    """Usage reported by a tool."""

    async def test_reported_usage(self) -> None:
        """FR-CTX9: given tools that report usage then return, throw, ask, report late, report
        invalid counts, and a needsApproval predicate that reports, when each runs in an agent,
        then each settled call gives one usage event holding the sum, emitted when it settles,
        before its tool.result or the interrupt event, the interrupted state including it; the
        throwing tool is charged; the late and the predicate reports are ignored; invalid counts
        are dropped and the usage is estimated; RunResult.usage and the next StepContext.usage
        include it
        """
        # Reports twice, then returns.
        seen: list[Usage] = []

        def watch(ctx: StepContext) -> Decision:
            seen.append(ctx.usage)
            return Proceed()

        def twice_execute(_input: object, ctx: ToolContext) -> object:
            report(ctx, PartialUsage(input_tokens=10, output_tokens=5))
            report(ctx, PartialUsage(input_tokens=1, output_tokens=1, cached_input_tokens=2))
            return "worked"

        twice = await run_with(work(twice_execute), [Middleware(before_model=watch)])
        summed = Usage(input_tokens=11, output_tokens=6, cached_input_tokens=2)
        self.assertEqual(usage_of(twice.events), [MODEL_USAGE, summed, ANSWER_USAGE])
        twice_kinds = kinds(twice.events)
        tool_phase = twice_kinds[twice_kinds.index("tool.call") :]
        self.assertEqual(tool_phase[:3], ["tool.call", "usage", "tool.result"])
        self.assertEqual(
            twice.result.usage, Usage(input_tokens=41, output_tokens=18, cached_input_tokens=2)
        )
        self.assertEqual(
            seen,
            [
                Usage(input_tokens=0, output_tokens=0),
                Usage(input_tokens=21, output_tokens=11, cached_input_tokens=2),
            ],
        )

        # Reports, then throws: charged all the same.
        def thrown_execute(_input: object, ctx: ToolContext) -> object:
            report(ctx, PartialUsage(input_tokens=3, output_tokens=2))
            raise RuntimeError("broken")

        thrown = await run_with(work(thrown_execute))
        self.assertEqual(
            usage_of(thrown.events),
            [MODEL_USAGE, Usage(input_tokens=3, output_tokens=2), ANSWER_USAGE],
        )

        # Reports, then asks: the usage event comes before the interrupt, and the state holds it.
        def asked_execute(_input: object, ctx: ToolContext) -> object:
            report(ctx, PartialUsage(input_tokens=4, output_tokens=1))
            return ToolElicitation(
                elicitation=Elicitation(message="Which one?", requested_schema={"type": "object"})
            )

        asked = await run_with(work(asked_execute))
        self.assertEqual(
            kinds(asked.events)[-4:], ["tool.call", "usage", "interrupt", "run.finished"]
        )
        self.assertEqual(usage_of(asked.events)[-1], Usage(input_tokens=4, output_tokens=1))
        assert asked.result.state is not None
        self.assertEqual(asked.result.state.usage, Usage(input_tokens=14, output_tokens=6))

        # Reports after its outcome settled: ignored.
        later: Callable[[PartialUsage], None] | None = None

        def late_execute(_input: object, ctx: ToolContext) -> object:
            nonlocal later
            later = ctx.report_usage
            return "worked"

        def late_report(ctx: StepContext) -> Decision:
            if ctx.step == 2 and later is not None:
                later(PartialUsage(input_tokens=100, output_tokens=100))
            return Proceed()

        late = await run_with(work(late_execute), [Middleware(before_model=late_report)])
        self.assertTrue(callable(later))
        self.assertEqual(usage_of(late.events), [MODEL_USAGE, ANSWER_USAGE])

        # Invalid counts: dropped, and the usage is estimated.
        def invalid_execute(_input: object, ctx: ToolContext) -> object:
            # The counts are untrusted: a negative and a fractional one, as parsed JSON gives them.
            report(ctx, PartialUsage(input_tokens=-1, output_tokens=json.loads("1.5")))
            return "worked"

        invalid = await run_with(work(invalid_execute))
        self.assertEqual(
            usage_of(invalid.events),
            [MODEL_USAGE, Usage(input_tokens=0, output_tokens=0, estimated=True), ANSWER_USAGE],
        )

        # A missing count is zero, a tool's worst case: the usage stays exact.
        def partial_execute(_input: object, ctx: ToolContext) -> object:
            report(ctx, PartialUsage(input_tokens=50))
            return "worked"

        partial = await run_with(work(partial_execute))
        self.assertEqual(usage_of(partial.events)[1], Usage(input_tokens=50, output_tokens=0))
        self.assertEqual(partial.result.usage, Usage(input_tokens=80, output_tokens=12))

        # A needsApproval predicate has no reporter.
        predicate_reporter: object = "unset"

        def predicate_approval(_input: object, ctx: ToolContext) -> bool:
            nonlocal predicate_reporter
            predicate_reporter = ctx.report_usage
            report(ctx, PartialUsage(input_tokens=9, output_tokens=9))
            return False

        def worked(_input: object, _ctx: ToolContext) -> object:
            return "worked"

        predicate = await run_with(work(worked, needs_approval=predicate_approval))
        self.assertIsNone(predicate_reporter)
        self.assertEqual(usage_of(predicate.events), [MODEL_USAGE, ANSWER_USAGE])

    async def test_output_allowance(self) -> None:
        """FR-CTX10: given budget maxOutputTokens 100 and a tool that reports outputTokens 60, then
        one that reports outputTokens 200, when the run's next step is planned, then the next
        request's maxOutputTokens is 100 minus the model's and the tool's output tokens, and with
        200 the run ends with budget before the next model call
        """

        def reporting(output_tokens: int) -> Tool[object]:
            def execute(_input: object, ctx: ToolContext) -> object:
                report(ctx, PartialUsage(input_tokens=0, output_tokens=output_tokens))
                return "worked"

            return work(execute)

        sixty = await run_with(reporting(60), [], 100)
        self.assertEqual([r.max_output_tokens for r in sixty.model.requests], [100, 35])

        two_hundred = await run_with(reporting(200), [], 100)
        self.assertEqual(len(two_hundred.model.requests), 1)
        self.assertEqual(two_hundred.result.stop_reason, "budget")

    async def test_charged_once_across_recovery(self) -> None:
        """FR-CTX30: given a durable run whose write tool reports { inputTokens: 5, outputTokens: 3
        }, killed after its settle save point, then killed after the next save point, when each is
        recovered, then the tool is not executed again and its usage is charged exactly once
        across the usage events of the two executions; the remaining charges are the model calls
        """
        executed = 0

        def write_execute(_input: object, ctx: ToolContext) -> object:
            nonlocal executed
            executed += 1
            report(ctx, PartialUsage(input_tokens=5, output_tokens=3))
            return "written"

        write = work(write_execute, effect="write")
        answer = text_turn(["Done."], 20, 7)

        def build(turns: Sequence[Sequence[ModelStreamPart]] | None = None) -> ScriptedModel:
            return ScriptedModel(
                [tool_turn([("c1", "work", "{}")]), answer] if turns is None else turns
            )

        def agent(turns: Sequence[Sequence[ModelStreamPart]] | None = None) -> Agent:
            return define_agent(
                name="writer",
                model=build(turns),
                tools=[write],
                budget=Budget(max_steps=3),
                clock=FixedClock(),
                ids=SequentialIds(),
            )

        @dataclass
        class Crash:
            events: list[AgentEvent]
            state: SerializedRunState
            journal: list[JournalEntry]

        async def killed_at(kill: Callable[[Save, int], bool]) -> Crash:
            """Run until the save that `kill` picks, which is written but whose execution dies."""
            killed = -1

            def answer_save(save: Save, index: int) -> SaveAnswer:
                nonlocal killed
                if killed < 0 and kill(save, index):
                    killed = index
                return "lost" if killed == index else "ok"

            port = SavePortDouble(answer=answer_save)
            events = await port.collect(agent().run("Write.", durable=port))
            saves = [recorded.save for recorded in port.saves]
            journal: dict[str, JournalEntry] = {}
            for save in saves:
                if isinstance(save, SaveEntry):
                    journal[save.entry.key] = save.entry
            checkpoint = next(
                (
                    save
                    for save in reversed(saves)
                    if isinstance(save, SaveState) and save.point in ("created", "model", "reply")
                ),
                None,
            )
            assert checkpoint is not None, "no checkpoint"
            return Crash(events, checkpoint.state, list(journal.values()))

        async def recover(crash: Crash) -> list[AgentEvent]:
            port = SavePortDouble(journal=crash.journal)
            return await port.collect(agent([answer]).run(resume=crash.state, durable=port))

        def tool_charges(events: Sequence[AgentEvent]) -> list[Usage]:
            return [
                usage
                for usage in usage_of(events)
                if usage.input_tokens == 5 and usage.output_tokens == 3
            ]

        # Killed after the settle save point: recovered from the reply checkpoint.
        executed = 0
        after_settle = await killed_at(lambda save, _index: save.point == "settle")
        self.assertEqual(after_settle.state.saved, "reply")
        from_reply = await recover(after_settle)
        self.assertEqual(executed, 1)
        self.assertEqual(len(tool_charges([*after_settle.events, *from_reply])), 1)
        self.assertEqual(
            usage_of(from_reply), [Usage(input_tokens=5, output_tokens=3), ANSWER_USAGE]
        )
        self.assertEqual(from_reply[-1], RunFinished(stop_reason="end", output="Done."))

        # Killed after the next save point, the second model checkpoint.
        executed = 0
        settled = False

        def after_settle_model(save: Save, _index: int) -> bool:
            nonlocal settled
            if save.point == "settle":
                settled = True
            return settled and save.point == "model"

        after_next = await killed_at(after_settle_model)
        self.assertEqual((after_next.state.step, after_next.state.saved), (2, "model"))
        self.assertEqual(after_next.state.usage, Usage(input_tokens=15, output_tokens=8))
        from_model = await recover(after_next)
        self.assertEqual(executed, 1)
        self.assertEqual(len(tool_charges([*after_next.events, *from_model])), 1)
        lost = usage_of(from_model)[0]
        self.assertTrue(lost.estimated)

# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/unit/failed-save-usage.test.ts
"""Generated durable runs whose saves fail or are lost (M16, FR-FU4).

The usage events of an execution count every model call and tool call it charged, but what a lost
save held. The reference's `core/test/unit/failed-save-usage.test.ts`, ported at the pin move
(M16 T12), with the same seed and draws; the FR-FU5 property of the transition stays apart.
"""

from collections.abc import AsyncIterator, Sequence
from dataclasses import dataclass

from lugos.core import (
    AbortSignal,
    Budget,
    FinishPart,
    FinishReason,
    ModelRequest,
    ModelStreamPart,
    PartialUsage,
    ReportedUsage,
    RunFailed,
    RunFinished,
    Save,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    UsageReported,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.save_port import SaveAnswer, SavePortDouble
from ..support.scripted_model import FixedClock, SequentialIds
from ..support.seeded import Seeded

Tokens = tuple[int, int]
"""Input and output tokens."""


@dataclass(frozen=True)
class Turn:
    """A model reply: the tool it calls (none for a final text answer), its usage, and what the
    tool reports when it runs, if anything.
    """

    tool: str | None
    usage: Tokens
    reports: Tokens | None = None


@dataclass(frozen=True)
class Scenario:
    """The replies, and the save that gets `answer`; the others are answered `ok`."""

    turns: Sequence[Turn]
    fail_at: int
    answer: SaveAnswer


def generate(random: Seeded) -> Scenario:
    """Draw a scenario as the reference does."""

    def usage() -> Tokens:
        return (random.int(0, 50), random.int(0, 50))

    length = random.int(1, 5)
    turns: list[Turn] = []
    for at in range(length):
        if at == length - 1:
            turns.append(Turn(None, usage()))
            continue
        tool = "write" if random.chance(0.6) else "read"
        if random.chance(0.7):
            turns.append(Turn(tool, usage(), usage()))
        else:
            turns.append(Turn(tool, usage()))
    answers: list[SaveAnswer] = ["reject", "throw", "lost"]
    return Scenario(turns, random.int(0, 4 * length), answers[random.int(0, 2)])


@dataclass
class Outcome:
    """A run's usage events summed, its result's usage, what the doubles charged, and whether the
    chosen save was made.
    """

    reported: Tokens
    result: Tokens
    charged: Tokens
    failed: bool
    end: str


async def run_scenario(scenario: Scenario) -> Outcome:
    """Run a scenario; the expected usage is counted from the doubles, not from the core."""
    charged = [0, 0]
    calls = 0
    last_report: Tokens | None = None

    class Generated:
        id = "test:generated"

        async def stream(
            self, request: ModelRequest, signal: AbortSignal
        ) -> AsyncIterator[ModelStreamPart]:
            nonlocal calls
            calls += 1
            if calls > len(scenario.turns):
                raise RuntimeError(f"unscripted model call {calls}")
            turn = scenario.turns[calls - 1]
            charged[0] += turn.usage[0]
            charged[1] += turn.usage[1]
            if turn.tool is not None:
                yield ToolCall(call_id=f"c{calls}", name=turn.tool, input="{}")
            else:
                yield TextDeltaPart(delta="Done.")
            reason = (
                FinishReason(unified="tool-calls")
                if turn.tool is not None
                else FinishReason(unified="stop")
            )
            reported = ReportedUsage(input_tokens=turn.usage[0], output_tokens=turn.usage[1])
            yield FinishPart(finish_reason=reason, usage=reported)

    def execute(_input: object, ctx: ToolContext) -> object:
        nonlocal last_report
        reports = scenario.turns[calls - 1].reports
        last_report = reports
        if reports is not None and ctx.report_usage is not None:
            ctx.report_usage(PartialUsage(input_tokens=reports[0], output_tokens=reports[1]))
            charged[0] += reports[0]
            charged[1] += reports[1]
        return "done"

    def tool(effect: str) -> Tool[object]:
        match effect:
            case "read" | "write" as kind:
                return Tool(
                    name=effect,
                    description="Works.",
                    input_schema={"type": "object"},
                    effect=kind,
                    execute=execute,
                )
            case _:
                raise AssertionError(effect)

    saves: list[Save] = []

    def answer(save: Save, index: int) -> SaveAnswer:
        saves.append(save)
        return scenario.answer if index == scenario.fail_at else "ok"

    port = SavePortDouble(answer=answer)
    agent = define_agent(
        name="a",
        model=Generated(),
        tools=[tool("read"), tool("write")],
        budget=Budget(max_steps=len(scenario.turns)),
        clock=FixedClock(),
        ids=SequentialIds(),
    )
    run = agent.run("Go", durable=port)
    events = await port.collect(run)
    result = await run.result
    # A settle save answered lost leaves its tool's usage to the execution that holds the run.
    failed = scenario.fail_at < len(saves)
    if (
        scenario.answer == "lost"
        and failed
        and saves[scenario.fail_at].point == "settle"
        and last_report is not None
    ):
        charged[0] -= last_report[0]
        charged[1] -= last_report[1]
    usages = [event.usage for event in events if isinstance(event, UsageReported)]
    last = events[-1]
    end = (
        str(last.error.code)
        if isinstance(last, RunFailed)
        else "run.finished"
        if isinstance(last, RunFinished)
        else type(last).__name__
    )
    return Outcome(
        reported=(
            sum(usage.input_tokens for usage in usages),
            sum(usage.output_tokens for usage in usages),
        ),
        result=(result.usage.input_tokens, result.usage.output_tokens),
        charged=(charged[0], charged[1]),
        failed=failed,
        end=end,
    )


class FailedSaveUsageTest(OfflineAsyncTestCase):
    """Usage of generated runs whose saves fail."""

    async def test_generated_runs(self) -> None:
        """FR-FU4: given 200 durable runs generated from a fixed seed, with read and write tools
        that report usage, and one save rejected, thrown or answered lost at a generated save
        point, when each runs, then its usage events sum to every model call and tool call it
        charged, except a tool usage held behind a lost settle save, and to RunResult.usage
        """
        random = Seeded(20261207)
        ends: set[str] = set()
        for index in range(200):
            scenario = generate(random)
            outcome = await run_scenario(scenario)
            label = f"case {index}: {scenario!r}"
            self.assertEqual(outcome.reported, outcome.charged, label)
            self.assertEqual(outcome.result, outcome.reported, label)
            ends.add(outcome.end)
            if not outcome.failed:
                self.assertEqual(outcome.end, "run.finished", label)
        self.assertEqual(sorted(ends), ["lease_lost", "run.finished", "run_store_failed"])

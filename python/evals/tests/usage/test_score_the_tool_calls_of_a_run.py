# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/evals/test/usage/score-the-tool-calls-of-a-run.test.ts
"""Task: check which tools an agent calls, and with which arguments, against what a case expects.

The reference's `TrajectoryOptions` object is `trajectory_match`'s arguments in Python.
"""

import json
from collections.abc import Iterator
from dataclasses import replace

from lugos.core import AgentEvent, JsonValue, RunFinished, RunStarted, ToolCall, ToolCalled
from lugos.evals import (
    ArgsMode,
    ArgsRule,
    EvalCase,
    Expected,
    NotScored,
    NotScoredCode,
    Scored,
    ScorerSummary,
    TrajectoryEntry,
    TrajectoryOrder,
    run_golden_set,
    trajectory_match,
)
from lugos.testing import OfflineAsyncTestCase

# Recorded runs: the tool calls each case made, as the model sent them (JSON text).
RUNS: dict[str, list[tuple[str, str]]] = {
    "book-trip": [
        ("weather", '{"city":"Lyon"}'),
        ("search_flights", '{"to":"LYS","date":"2026-12-24","seat":"aisle"}'),
    ],
    "no-tools": [],
}


def recorded(case: EvalCase, trial: int) -> Iterator[AgentEvent]:
    """Yield the recorded run of `case`."""
    yield RunStarted(run_id=f"run-{case.id}", agent="travel")
    for index, (name, input) in enumerate(RUNS.get(case.id, [])):
        yield ToolCalled(call=ToolCall(call_id=f"c{index}", name=name, input=input))
    yield RunFinished(stop_reason="end", output="Booked.")


# What the case expects: the flight search must happen, with the right destination and date;
# other arguments and other tools do not matter.
FLIGHT = TrajectoryEntry(name="search_flights", input={"to": "LYS", "date": "2026-12-24"})
CASES = [
    EvalCase(id="book-trip", expected=Expected(trajectory=(FLIGHT,))),
    EvalCase(id="no-tools"),
]


class ScoreTheToolCallsTest(OfflineAsyncTestCase):
    """Score the tool calls of a run."""

    async def test_includes_and_partial(self) -> None:
        """given a run with an extra tool call and extra arguments, when trajectoryMatch scores
        it with includes and partial arguments, then it scores 1, and a case without an expected
        trajectory is not scored
        """
        order: TrajectoryOrder = "includes"
        args: ArgsMode = "partial"

        report = await run_golden_set(
            cases=CASES, run=recorded, scorers=[trajectory_match(order, args=args)]
        )

        self.assertEqual(report.results[0].scores["trajectoryMatch"], Scored(score=1))
        not_applicable: NotScoredCode = "not_applicable"
        self.assertEqual(
            report.results[1].scores["trajectoryMatch"],
            NotScored(not_scored="case no-tools has no expected trajectory", code=not_applicable),
        )
        # Not scored is never 0: the mean is over scored cases only.
        self.assertEqual(
            report.scorers["trajectoryMatch"], ScorerSummary(mean=1, scored=1, not_scored=1)
        )

    async def test_tool_rule_wins(self) -> None:
        """given a date the model may write in another format, when a tool override compares it
        with a function, then that rule wins over the global argument mode
        """

        def same_day(actual: JsonValue, expected: JsonValue) -> bool:
            return "2026-12-24" in json.dumps(actual) and "LYS" in json.dumps(expected)

        rule: ArgsRule = same_day
        strict = trajectory_match("includes", args="exact")
        lenient = trajectory_match("includes", args="exact", tools={"search_flights": rule})

        report = await run_golden_set(
            cases=CASES[:1],
            run=recorded,
            scorers=[strict, replace(lenient, name="trajectoryMatchLenient")],
        )

        self.assertEqual(
            report.results[0].scores,
            {"trajectoryMatch": Scored(score=0), "trajectoryMatchLenient": Scored(score=1)},
        )

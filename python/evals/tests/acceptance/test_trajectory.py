# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/evals/test/acceptance/trajectory.test.ts
"""FR-EVL6: the trajectory decision table of the M11 specification (plan.md).

One test per row, scored by `trajectory_match` through the package's entry point (ADR 0014,
section 4).
"""

import json
from collections.abc import Mapping
from dataclasses import dataclass

from lugos.core import (
    AgentEvent,
    JsonValue,
    RunFinished,
    RunStarted,
    ToolCall,
    ToolCalled,
    result_from_events,
)
from lugos.evals import (
    ArgsMode,
    ArgsRule,
    EvalCase,
    Expected,
    NotScored,
    Scored,
    ScoreResult,
    ScorerInput,
    TrajectoryEntry,
    TrajectoryOrder,
    trajectory_match,
)
from lugos.testing import OfflineAsyncTestCase


@dataclass(frozen=True)
class Options:
    """The options of one row: the order, the argument mode and the tools' own rules."""

    order: TrajectoryOrder
    args: ArgsMode = "exact"
    tools: Mapping[str, ArgsRule] | None = None


def e(name: str, input: JsonValue) -> TrajectoryEntry:
    """Return `a(1)` as an expected entry: the tool name and its parsed arguments."""
    return TrajectoryEntry(name=name, input=input)


def c(name: str, input: JsonValue) -> tuple[str, str]:
    """Return `a(1)` as an actual tool call: the arguments as the model sent them, JSON text."""
    return name, json.dumps(input, separators=(",", ":"))


async def score(
    options: Options,
    expected: list[TrajectoryEntry] | None,
    actual: list[tuple[str, str]],
) -> ScoreResult:
    """Score a run whose model asked for `actual` against a case expecting `expected`."""
    events: list[AgentEvent] = [
        RunStarted(run_id="r", agent="a"),
        *(
            ToolCalled(call=ToolCall(call_id=f"c{index}", name=name, input=input))
            for index, (name, input) in enumerate(actual)
        ),
        RunFinished(stop_reason="end", output="done"),
    ]
    case = (
        EvalCase(id="case")
        if expected is None
        else EvalCase(id="case", expected=Expected(trajectory=tuple(expected)))
    )
    scorer = trajectory_match(options.order, args=options.args, tools=options.tools)
    return await scorer.score(
        ScorerInput(case=case, events=events, result=result_from_events(events))
    )


def same_id(actual: JsonValue, expected: JsonValue) -> bool:
    """Compare only the `id` of two objects."""
    return (
        isinstance(actual, dict)
        and isinstance(expected, dict)
        and actual.get("id") == expected.get("id")
    )


ROWS: list[tuple[int, Options, list[TrajectoryEntry], list[tuple[str, str]], int]] = [
    (1, Options("same"), [e("a", 1), e("b", 2)], [c("a", 1), c("b", 2)], 1),
    (2, Options("same"), [e("a", 1), e("b", 2)], [c("b", 2), c("a", 1)], 0),
    (3, Options("anyOrder"), [e("a", 1), e("b", 2)], [c("b", 2), c("a", 1)], 1),
    (4, Options("anyOrder"), [e("a", 1)], [c("a", 1), c("a", 1)], 0),
    (5, Options("includes"), [e("a", 1)], [c("c", {}), c("a", 1), c("d", {})], 1),
    (6, Options("includes"), [e("a", 1), e("a", 1)], [c("a", 1)], 0),
    (7, Options("onlyExpected"), [e("a", 1), e("b", 2)], [c("a", 1)], 1),
    (8, Options("onlyExpected"), [e("a", 1)], [c("a", 1), c("c", {})], 0),
    (9, Options("same", args="ignore"), [e("a", 1)], [c("a", 9)], 1),
    (10, Options("same", args="partial"), [e("a", {"x": 1})], [c("a", {"x": 1, "y": 2})], 1),
    (11, Options("same", args="partial"), [e("a", {"x": [1]})], [c("a", {"x": [1, 2]})], 0),
    (
        12,
        Options("includes", args="partial"),
        [e("a", {"x": 1}), e("a", {"y": 2})],
        [c("a", {"x": 1, "y": 2}), c("a", {"x": 1})],
        1,
    ),
    (13, Options("same"), [TrajectoryEntry(name="a", raw="abc")], [c("a", "abc")], 0),
    (
        14,
        Options("same", tools={"a": "ignore"}),
        [e("a", 1), e("b", 2)],
        [c("a", 9), c("b", 2)],
        1,
    ),
    (
        15,
        Options("same", tools={"a": same_id}),
        [e("a", {"id": 1, "t": 2})],
        [c("a", {"id": 1, "t": 3})],
        1,
    ),
    (
        16,
        Options("same", args="partial"),
        [e("a", {"o": {"x": 1}})],
        [c("a", {"o": {"x": 1, "y": 2}})],
        1,
    ),
    (17, Options("onlyExpected"), [e("a", 1)], [c("a", 1), c("a", 1)], 0),
    (18, Options("same"), [], [], 1),
]


class TrajectoryTest(OfflineAsyncTestCase):
    """FR-EVL6."""

    async def test_decision_table(self) -> None:
        """FR-EVL6: given row ${row} of the trajectory decision table, when trajectoryMatch scores
        it, then the score is ${value}
        """
        for row, options, expected, actual, value in ROWS:
            with self.subTest(row=row):
                self.assertEqual(await score(options, expected, actual), Scored(score=value))

    async def test_no_expected_trajectory(self) -> None:
        """FR-EVL6: given a case without an expected trajectory, when trajectoryMatch scores it,
        then it is not scored with code not_applicable, while an override still wins over the
        global mode
        """
        missing = await score(Options("same"), None, [c("a", 1)])

        self.assertEqual(
            missing,
            NotScored(not_scored="case case has no expected trajectory", code="not_applicable"),
        )
        # Row 14 again with the global mode the override replaces: exact alone would give 0.
        self.assertEqual(await score(Options("same"), [e("a", 1)], [c("a", 9)]), Scored(score=0))
        self.assertEqual(
            await score(
                Options("same", args="ignore", tools={"a": "exact"}), [e("a", 1)], [c("a", 9)]
            ),
            Scored(score=0),
        )

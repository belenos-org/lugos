# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Trajectories and their matching (ADR 0014, sections 3 and 4).

A trajectory is a multiset of tool calls: a call repeated twice must be matched twice, by a
maximum bipartite matching.
"""

from collections.abc import Callable, Mapping, Sequence
from typing import Literal, TypeAlias

from lugos.core import UNSET, AgentEvent, JsonValue, ToolCall, ToolCalled

from .json import parse
from .score import EvalCase, NotScored, Scored, ScoreResult, ScorerInput, TrajectoryEntry

TrajectoryOrder: TypeAlias = Literal["same", "anyOrder", "includes", "onlyExpected"]
"""How a trajectory's order is compared, named from the actual run."""

ArgsMode: TypeAlias = Literal["exact", "ignore", "partial"]
"""How a tool call's arguments are compared."""

ArgsRule: TypeAlias = ArgsMode | Callable[[JsonValue, JsonValue], bool]
"""A tool's own rule: an argument mode, or a comparator of the actual and expected arguments."""


def trajectory_entry(call: ToolCall) -> TrajectoryEntry:
    """Return the entry of one tool call: its input parsed as JSON, or kept as `raw` text."""
    try:
        return TrajectoryEntry(name=call.name, input=parse(call.input))
    except ValueError:
        return TrajectoryEntry(name=call.name, raw=call.input)


def trajectory_of(events: Sequence[AgentEvent]) -> list[TrajectoryEntry]:
    """Return the tool calls the model asked for, in order: denied ones included."""
    return [trajectory_entry(event.call) for event in events if isinstance(event, ToolCalled)]


def equal(a: JsonValue, b: JsonValue, partial: bool = False) -> bool:
    """Deep equality of JSON values, or with `partial` of the expected keys only.

    Key order is free; as in the reference, a boolean never equals a number.
    """
    if isinstance(a, list) or isinstance(b, list):
        return (
            isinstance(a, list)
            and isinstance(b, list)
            and len(a) == len(b)
            and all(equal(x, y) for x, y in zip(a, b, strict=True))
        )
    if not isinstance(a, dict) or not isinstance(b, dict):
        return a is b if isinstance(a, bool) or isinstance(b, bool) else a == b
    if not partial and len(a) != len(b):
        return False
    return all(key in a and equal(a[key], item, partial) for key, item in b.items())


def _text(entry: TrajectoryEntry) -> JsonValue:
    return entry.raw if entry.input is UNSET else entry.input


def _args_match(actual: TrajectoryEntry, expected: TrajectoryEntry, rule: ArgsRule) -> bool:
    if rule == "ignore":
        return True
    if actual.input is UNSET or expected.input is UNSET:
        if callable(rule):
            return rule(_text(actual), _text(expected))
        return actual.input is UNSET and expected.input is UNSET and actual.raw == expected.raw
    if callable(rule):
        return rule(actual.input, expected.input)
    return equal(actual.input, expected.input, rule == "partial")


def _max_matching(left: int, right: int, fits: Callable[[int, int], bool]) -> int:
    """Return the size of a maximum matching between `left` and `right` items."""
    owner: list[int | None] = [None] * right

    def assign(i: int, seen: list[bool]) -> bool:
        for j in range(right):
            if seen[j] or not fits(i, j):
                continue
            seen[j] = True
            holder = owner[j]
            if holder is None or assign(holder, seen):
                owner[j] = i
                return True
        return False

    return len([i for i in range(left) if assign(i, [False] * right)])


def score_trajectory(
    input: ScorerInput[EvalCase],
    order: TrajectoryOrder,
    args: ArgsMode,
    tools: Mapping[str, ArgsRule],
) -> ScoreResult:
    """Score 1 when the tool calls match `case.expected.trajectory` under the modes, else 0."""
    expected = None if input.case.expected is None else input.case.expected.trajectory
    if expected is None:
        reason = f"case {input.case.id} has no expected trajectory"
        return NotScored(not_scored=reason, code="not_applicable")
    actual = trajectory_of(input.events)

    def fits(i: int, j: int) -> bool:
        call, wanted = actual[i], expected[j]
        return call.name == wanted.name and _args_match(call, wanted, tools.get(wanted.name, args))

    def matched() -> int:
        return _max_matching(len(actual), len(expected), fits)

    if order == "same":
        passed = len(actual) == len(expected) and all(fits(i, i) for i in range(len(actual)))
    elif order == "anyOrder":
        passed = len(actual) == len(expected) and matched() == len(actual)
    elif order == "includes":
        passed = matched() == len(expected)
    else:
        passed = matched() == len(actual)
    return Scored(score=1 if passed else 0)

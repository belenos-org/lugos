# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The data-driven runner of the event fixtures (ADR 0018, section 4).

A fixture with `driver: "data"` describes its whole scenario in `setup`; the runner builds that
agent through lugos.core's public API, runs it, and compares each event and the folded result with
the fixture's lines in canonical form.
"""

import json
from collections.abc import AsyncIterator, Mapping, Sequence
from pathlib import Path

from lugos.core import (
    AbortSignal,
    AgentEvent,
    Budget,
    JsonValue,
    ModelRequest,
    ModelStreamPart,
    define_agent,
    event_to_json,
    result_to_json,
    stream_part_from_json,
)
from lugos.testing import OfflineAsyncTestCase, canonical, sequential_ids

EVENTS = Path(__file__).resolve().parents[4] / "conformance" / "fixtures" / "events"

# The data fixtures this runner reproduces, by path under fixtures/events.
RUNNABLE = {"text-run/streamed-text.jsonl"}
# The data fixtures that need what a later task builds, with that task.
PENDING = {
    "answers-and-tool-errors/denied-with-reason.jsonl": "T8b",
    "budgets/usage-summed.jsonl": "T8a",
    "cancellation/abort-during-stream.jsonl": "T8a",
    "configuration/duplicate-tool-names.jsonl": "T8a",
    "incomplete-replies/finish-length.jsonl": "T8a",
    "interrupt-resume/approved.jsonl": "T8b",
    "long-run/max-steps.jsonl": "T8a",
    "provider-data/kept-out-of-events.jsonl": "T8a",
    "tool-loop/parallel-ranked.jsonl": "T8a",
    "usage-details/cached-input-summed.jsonl": "T8a",
}


def as_object(value: JsonValue) -> Mapping[str, JsonValue]:
    """Narrow a JSON value to an object, or fail the fixture."""
    if not isinstance(value, dict):
        raise AssertionError(f"expected a JSON object, got {value!r}")
    return value


def as_list(value: JsonValue) -> Sequence[JsonValue]:
    """Narrow a JSON value to an array, or fail the fixture."""
    if not isinstance(value, list):
        raise AssertionError(f"expected a JSON array, got {value!r}")
    return value


def as_str(value: JsonValue) -> str:
    """Narrow a JSON value to a string, or fail the fixture."""
    if not isinstance(value, str):
        raise AssertionError(f"expected a JSON string, got {value!r}")
    return value


def as_int(value: JsonValue) -> int:
    """Narrow a JSON value to an integer, or fail the fixture."""
    if isinstance(value, bool) or not isinstance(value, int):
        raise AssertionError(f"expected a JSON integer, got {value!r}")
    return value


def read_fixture(path: Path) -> tuple[Mapping[str, JsonValue], list[JsonValue]]:
    """Return the header of a fixture and its other lines, parsed."""
    lines = [json.loads(line) for line in path.read_text("utf-8").splitlines() if line]
    return as_object(lines[0]), lines[1:]


def data_fixtures() -> dict[str, Path]:
    """Every fixture with `driver: "data"`, by its path under fixtures/events."""
    found: dict[str, Path] = {}
    for path in sorted(EVENTS.glob("*/*.jsonl")):
        header, _ = read_fixture(path)
        if header.get("driver") == "data":
            found[path.relative_to(EVENTS).as_posix()] = path
    return found


class ScriptedTurns:
    """The scripted model of the data vocabulary: each model call yields the next turn's parts."""

    def __init__(self, model: Mapping[str, JsonValue]) -> None:
        """Read the model's id and turns from the setup."""
        self.id = as_str(model["id"])
        self._turns = [
            [stream_part_from_json(part) for part in as_list(turn)]
            for turn in as_list(model["turns"])
        ]
        self._calls = 0

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Yield the next turn; a model call past the turns raises."""
        self._calls += 1
        if self._calls > len(self._turns):
            raise RuntimeError(f"unscripted model call {self._calls}")
        for part in self._turns[self._calls - 1]:
            yield part


async def run_fixture(setup: Mapping[str, JsonValue]) -> list[JsonValue]:
    """Run a data scenario; return its events and its result line as JSON values.

    The vocabulary read so far is the text run's: stub tools, an abort and a resume come with the
    runtime that runs them (T8a, T8b). lugos.core takes no clock yet, and no event of a text run
    carries a time.
    """
    unread = {"tools", "abortAfter", "resume"} & {key for key, value in setup.items() if value}
    if unread:
        raise AssertionError(f"the runner does not read {sorted(unread)} yet")
    agent_setup = as_object(setup["agent"])
    budget = as_object(agent_setup["budget"])
    instructions = agent_setup.get("instructions")
    agent = define_agent(
        name=as_str(agent_setup["name"]),
        instructions=None if instructions is None else as_str(instructions),
        model=ScriptedTurns(as_object(setup["model"])),
        budget=Budget(max_steps=as_int(budget["maxSteps"])),
        ids=sequential_ids(as_str(as_object(setup["ids"])["prefix"])),
    )
    run = agent.run(as_str(setup["input"]))
    events: list[AgentEvent] = [event async for event in run]
    lines: list[JsonValue] = [event_to_json(event) for event in events]
    lines.append({"result": result_to_json(await run.result)})
    return lines


class EventFixturesTest(OfflineAsyncTestCase):
    """The Python implementation reproduces the reference's data fixtures."""

    async def test_data_fixtures(self) -> None:
        """FR-LANG9: given every event fixture this runner reproduces so far, when the Python
        data-driven runner runs each driver: "data" fixture, then each event and the final result
        line equal the fixture in canonical form, line by line for exact fixtures
        """
        fixtures = data_fixtures()
        self.assertEqual(sorted(RUNNABLE | PENDING.keys()), sorted(fixtures))
        for name in sorted(RUNNABLE):
            with self.subTest(name):
                header, expected = read_fixture(fixtures[name])
                self.assertEqual(header.get("order"), "exact")
                lines = await run_fixture(as_object(header["setup"]))
                self.assertEqual(
                    [canonical(line) for line in lines], [canonical(line) for line in expected]
                )

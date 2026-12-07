# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The data-driven runner of the event fixtures (ADR 0018, section 4).

A fixture with `driver: "data"` describes its whole scenario in `setup`; the runner builds that
agent through lugos.core's public API, runs it, and compares each event and the folded result with
the fixture's lines in canonical form.
"""

import asyncio
import json
import re
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping, Sequence
from functools import partial
from pathlib import Path
from typing import get_args

from lugos.core import (
    AbortController,
    AbortSignal,
    Budget,
    FinishPart,
    FinishReason,
    JsonValue,
    LugosError,
    ModelRequest,
    ModelStreamPart,
    ReportedUsage,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolError,
    ToolErrorCode,
    approval_answer_from_json,
    define_agent,
    event_to_json,
    result_to_json,
    stream_part_from_json,
)
from lugos.testing import (
    OfflineAsyncTestCase,
    canonical,
    fake_model,
    fixed_clock,
    sequential_ids,
)

from ..support.core_scenarios import CORE_CODE, Recorder

EVENTS = Path(__file__).resolve().parents[4] / "conformance" / "fixtures" / "events"

# The data fixtures this runner reproduces, by path under fixtures/events.
RUNNABLE = {
    "answers-and-tool-errors/denied-with-reason.jsonl",
    "budgets/usage-summed.jsonl",
    "cancellation/abort-during-stream.jsonl",
    "configuration/duplicate-tool-names.jsonl",
    "incomplete-replies/finish-length.jsonl",
    "interrupt-resume/approved.jsonl",
    "long-run/max-steps.jsonl",
    "provider-data/kept-out-of-events.jsonl",
    "text-run/streamed-text.jsonl",
    "tool-loop/parallel-ranked.jsonl",
    "usage-details/cached-input-summed.jsonl",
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


CORE_FILES = {
    path.name.removesuffix(".test.ts")
    for folder in ("acceptance", "unit")
    for path in (EVENTS.parents[2] / "typescript" / "packages" / "core" / "test" / folder).glob(
        "*.test.ts"
    )
}
"""The folders of the core's event fixtures: one per acceptance or unit file of the reference's
core (the unit files' fixtures came with M16's pin move, FR-FU17)."""


def code_fixtures() -> list[str]:
    """Return every fixture with `driver: "code"`, by its path under fixtures/events."""
    return [
        path.relative_to(EVENTS).as_posix()
        for path in sorted(EVENTS.glob("*/*.jsonl"))
        if read_fixture(path)[0].get("driver") == "code"
    ]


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


class StubTools:
    """The stub tools of the data vocabulary: each answers its calls by tool call id.

    A call with a completion rank settles only after every lower-ranked call of its batch (the
    tool calls of one model turn) has settled.
    """

    def __init__(self, setup: Mapping[str, JsonValue]) -> None:
        """Read the tools, and the batches of the scripted turns."""
        self.ranks: dict[str, int] = {}
        self.batches: dict[str, list[str]] = {}
        self.settled: dict[str, asyncio.Event] = {}
        for turn in as_list(as_object(setup["model"])["turns"]):
            batch = [
                as_str(as_object(part)["callId"])
                for part in as_list(turn)
                if as_object(part)["type"] == "tool-call"
            ]
            for call_id in batch:
                self.batches[call_id] = batch
        self.tools = [self.stub(as_object(tool)) for tool in as_list(setup["tools"])]

    def stub(self, tool: Mapping[str, JsonValue]) -> Tool[object]:
        """Return the stub tool `tool` describes."""
        calls = {key: as_object(value) for key, value in as_object(tool["calls"]).items()}
        for call_id, call in calls.items():
            if "rank" in call:
                self.ranks[call_id] = as_int(call["rank"])
                self.settled[call_id] = asyncio.Event()

        async def execute(_input: object, ctx: ToolContext) -> object:
            call = calls[ctx.call_id]
            rank = self.ranks.get(ctx.call_id)
            if rank is not None:
                for other in self.batches[ctx.call_id]:
                    if self.ranks.get(other, rank) < rank:
                        await self.settled[other].wait()
                self.settled[ctx.call_id].set()
            if "error" in call:
                error = as_object(call["error"])
                return ToolError(
                    code=tool_error_code(error["code"]), message=as_str(error["message"])
                )
            if "throw" in call:
                raise RuntimeError(as_str(call["throw"]))
            return call["value"]

        match tool["effect"]:
            case "read" | "write" | "external" as effect:
                pass
            case other:
                raise AssertionError(f"expected an effect, got {other!r}")
        return Tool(
            name=as_str(tool["name"]),
            description=as_str(tool["description"]),
            input_schema=dict(as_object(tool["inputSchema"])),
            effect=effect,
            execute=execute,
            idempotent=tool.get("idempotent") is True,
            needs_approval=tool.get("needsApproval") is True,
        )


def tool_error_code(code: JsonValue) -> ToolErrorCode:
    """Narrow a JSON value to a tool error code, or fail the fixture."""
    codes = get_args(ToolErrorCode)
    if code not in codes:
        raise AssertionError(f"expected a tool error code, got {code!r}")
    return codes[codes.index(code)]


def optional_int(value: JsonValue) -> int | None:
    """Narrow an optional JSON value to an integer."""
    return None if value is None else as_int(value)


async def run_fixture(setup: Mapping[str, JsonValue]) -> list[JsonValue]:
    """Run a data scenario; return its events and its final line as JSON values.

    With `resume`, an interrupted run resumes with the answers given by tool call id, and the
    final line is the resumed run's result. The data vocabulary has no `toolChoice`,
    `streamText` or `endOn` at the pin.
    """
    unread = {"toolChoice", "streamText", "endOn"} & set(as_object(setup["agent"]))
    if unread:
        raise AssertionError(f"the runner does not read {sorted(unread)}")
    agent_setup = as_object(setup["agent"])
    budget = as_object(agent_setup["budget"])
    instructions = agent_setup.get("instructions")
    clock = as_object(setup["clock"])
    try:
        agent = define_agent(
            name=as_str(agent_setup["name"]),
            instructions=None if instructions is None else as_str(instructions),
            model=ScriptedTurns(as_object(setup["model"])),
            tools=StubTools(setup).tools,
            max_parallel_tools=as_int(agent_setup.get("maxParallelTools", 4)),
            budget=Budget(
                max_steps=as_int(budget["maxSteps"]),
                max_input_tokens=optional_int(budget.get("maxInputTokens")),
                max_output_tokens=optional_int(budget.get("maxOutputTokens")),
            ),
            clock=fixed_clock(as_int(clock["start"]), as_int(clock["step"])),
            ids=sequential_ids(as_str(as_object(setup["ids"])["prefix"])),
        )
    except LugosError as error:
        thrown: JsonValue = {
            "name": type(error).__name__,
            "code": error.code,
            "message": error.message,
        }
        return [{"thrown": thrown}]
    controller = AbortController()
    abort_after = setup.get("abortAfter")
    run = agent.run(as_str(setup["input"]), signal=controller.signal)
    lines: list[JsonValue] = []
    async for event in run:
        lines.append(event_to_json(event))
        if len(lines) == abort_after:
            controller.abort()
    result = await run.result
    resume = setup.get("resume")
    if resume is not None and result.stop_reason == "interrupted" and result.state is not None:
        answers = as_object(as_object(resume)["answers"])
        approvals = {
            request.request_id: approval_answer_from_json(answers[request.call.call_id])
            for request in result.state.approvals
            if request.call is not None and request.call.call_id in answers
        }
        run = agent.run(resume=result.state, approvals=approvals, signal=controller.signal)
        async for event in run:
            lines.append(event_to_json(event))
            if len(lines) == abort_after:
                controller.abort()
        result = await run.result
    lines.append({"result": result_to_json(result)})
    return lines


async def stuck_tool() -> list[JsonValue]:
    """Run the code scenario of cancellation/abort-during-a-stuck-tool."""
    started = asyncio.Event()

    async def execute(_input: object, _ctx: ToolContext) -> object:
        started.set()
        return await asyncio.get_running_loop().create_future()

    stuck = Tool[object](
        name="stuck",
        description="Never looks at its signal.",
        input_schema={"type": "object"},
        effect="read",
        execute=execute,
    )
    controller = AbortController()
    agent = define_agent(
        name="a",
        model=fake_model(
            [
                [
                    ToolCall(call_id="c1", name="stuck", input="{}"),
                    FinishPart(
                        finish_reason=FinishReason(unified="tool-calls"),
                        usage=ReportedUsage(input_tokens=10, output_tokens=5),
                    ),
                ],
                [
                    TextDeltaPart(delta="never"),
                    FinishPart(finish_reason=FinishReason(unified="stop")),
                ],
            ],
            "test:scripted",
        ),
        tools=[stuck],
        budget=Budget(max_steps=2),
        clock=fixed_clock(0, 1),
        ids=sequential_ids("id-"),
    )
    run = agent.run("Go", signal=controller.signal)

    async def record() -> list[JsonValue]:
        return [event_to_json(event) async for event in run]

    recorded = asyncio.ensure_future(record())
    await started.wait()
    controller.abort()
    lines = await recorded
    lines.append({"result": result_to_json(await run.result)})
    return lines


async def core_scenario(scenario: Callable[[Recorder], Awaitable[None]]) -> list[JsonValue]:
    """Run a core code scenario and return its recorded lines."""
    recorder = Recorder()
    await scenario(recorder)
    return recorder.output()


# The code fixtures whose ported scenario runs here, by path under fixtures/events.
CODE: dict[str, Callable[[], Awaitable[list[JsonValue]]]] = {
    "cancellation/abort-during-a-stuck-tool.jsonl": stuck_tool,
    **{name: partial(core_scenario, scenario) for name, scenario in CORE_CODE.items()},
}


OUTSIDE = {"run.started", "run.finished", "run.error", "result", "thrown"}
"""Lines outside steps: compared in place even in `per-step-multiset` mode."""

Renaming = tuple[dict[str, str], dict[str, str]]
"""A renaming of drawn ids, both ways, so that it stays a bijection."""


def kind_of(value: JsonValue) -> str:
    """Return a line's kind: its event type, or `result` or `thrown` for the final line."""
    line = as_object(value)
    kind = line.get("type")
    return kind if isinstance(kind, str) else next(iter(line))


def outcome_of(value: JsonValue) -> JsonValue:
    """Keep only the stop reason and output of a result line (ADR 0018, section 4)."""
    if kind_of(value) != "result":
        return value
    result = as_object(as_object(value)["result"])
    return {"result": {key: result[key] for key in ("stopReason", "output") if key in result}}


def match_values(
    expected: JsonValue, actual: JsonValue, renaming: Renaming, ids: re.Pattern[str]
) -> Renaming | None:
    """Extend `renaming` so that `actual` maps onto `expected`, or return None."""
    if isinstance(expected, str) and isinstance(actual, str):
        a, b = ids.split(expected), ids.split(actual)
        if len(a) != len(b):
            return None
        forward, backward = dict(renaming[0]), dict(renaming[1])
        for index, (x, y) in enumerate(zip(a, b, strict=True)):
            if index % 2 == 0:
                if x != y:
                    return None
            elif y not in forward and x not in backward:
                forward[y], backward[x] = x, y
            elif forward.get(y) != x or backward.get(x) != y:
                return None
        return forward, backward
    if isinstance(expected, list) and isinstance(actual, list):
        if len(expected) != len(actual):
            return None
        current: Renaming | None = renaming
        for x, y in zip(expected, actual, strict=True):
            current = None if current is None else match_values(x, y, current, ids)
        return current
    if isinstance(expected, dict) and isinstance(actual, dict):
        if sorted(expected) != sorted(actual):
            return None
        current = renaming
        for key in sorted(expected):
            current = (
                None if current is None else match_values(expected[key], actual[key], current, ids)
            )
        return current
    return renaming if canonical(expected) == canonical(actual) else None


def segments_of(values: Sequence[JsonValue]) -> list[list[int]]:
    """Split lines into segments: a line outside steps alone, or a step's lines."""
    segments: list[list[int]] = []
    step: list[int] | None = None
    for index, value in enumerate(values):
        kind = kind_of(value)
        if kind in OUTSIDE:
            step = None
            segments.append([index])
        elif kind == "step.started" or step is None:
            step = [index]
            segments.append(step)
        else:
            step.append(index)
    return segments


def same_per_step(expected: Sequence[JsonValue], actual: Sequence[JsonValue], prefix: str) -> bool:
    """Whether each step's lines match as a multiset, the other lines in place, under one renaming
    of the drawn ids over the whole fixture.
    """
    want = [outcome_of(value) for value in expected]
    got = [outcome_of(value) for value in actual]
    left, right = segments_of(want), segments_of(got)

    def shape(segments: list[list[int]], values: list[JsonValue]) -> list[tuple[str, int]]:
        return [(kind_of(values[segment[0]]), len(segment)) for segment in segments]

    if shape(left, want) != shape(right, got):
        return False
    ids = re.compile(f"({re.escape(prefix)}\\d+)")

    def solve(segment: int, renaming: Renaming) -> Renaming | None:
        if segment == len(left):
            return renaming

        def assign(position: int, used: frozenset[int], current: Renaming) -> Renaming | None:
            if position == len(left[segment]):
                return solve(segment + 1, current)
            for candidate in right[segment]:
                if candidate in used:
                    continue
                matched = match_values(want[left[segment][position]], got[candidate], current, ids)
                solved = matched and assign(position + 1, used | {candidate}, matched)
                if solved:
                    return solved
            return None

        return assign(0, frozenset(), renaming)

    return solve(0, ({}, {})) is not None


class EventFixturesTest(OfflineAsyncTestCase):
    """The Python implementation reproduces the reference's event fixtures."""

    async def test_data_fixtures(self) -> None:
        """FR-LANG9: given every event fixture, when the Python
        data-driven runner runs each driver: "data" fixture, then each event and the final result
        line equal the fixture in canonical form, line by line for exact fixtures
        """
        fixtures = data_fixtures()
        self.assertEqual(sorted(RUNNABLE), sorted(fixtures))
        for name in sorted(RUNNABLE):
            with self.subTest(name):
                header, expected = read_fixture(fixtures[name])
                self.assertEqual(header.get("order"), "exact")
                lines = await run_fixture(as_object(header["setup"]))
                self.assertEqual(
                    [canonical(line) for line in lines], [canonical(line) for line in expected]
                )

    async def test_code_fixtures(self) -> None:
        """FR-LANG9: given the driver: "code" fixtures of the core, when the Python test builds
        each scenario as code, then each event and the final result line equal the fixture in
        canonical form, line by line for exact fixtures and per step for per-step-multiset ones,
        the drawn ids through one renaming over the whole fixture
        """
        core = {name for name in code_fixtures() if name.split("/")[0] in CORE_FILES}
        self.assertEqual(sorted(core), sorted(CODE))
        for name, scenario in sorted(CODE.items()):
            with self.subTest(name):
                header, expected = read_fixture(EVENTS / name)
                self.assertEqual(header.get("driver"), "code")
                lines = await scenario()
                if header.get("order") == "exact":
                    self.assertEqual(
                        [canonical(line) for line in lines],
                        [canonical(line) for line in expected],
                    )
                else:
                    self.assertEqual(header.get("order"), "per-step-multiset")
                    prefix = as_str(as_object(as_object(header["setup"])["ids"])["prefix"])
                    self.assertTrue(same_per_step(expected, lines, prefix), lines)

    def test_per_step_comparison(self) -> None:
        """compares a per-step-multiset fixture: a step's lines in another order and other drawn
        ids match; another value, a line moved across steps or an id mapped twice do not
        """
        step: list[JsonValue] = [{"type": "step.started", "step": 1}]
        a: JsonValue = {"type": "usage", "id": "id-1"}
        b: JsonValue = {"type": "tool.result", "id": "id-2"}
        end: JsonValue = {"type": "run.finished", "id": "id-1"}
        self.assertTrue(same_per_step([*step, a, b, end], [*step, b, a, end], "id-"))
        renamed: list[JsonValue] = [
            *step,
            {"type": "usage", "id": "id-7"},
            {"type": "tool.result", "id": "id-8"},
            {"type": "run.finished", "id": "id-7"},
        ]
        self.assertTrue(same_per_step([*step, a, b, end], renamed, "id-"))
        twice: list[JsonValue] = [*step, a, {"type": "tool.result", "id": "id-1"}, end]
        self.assertFalse(same_per_step([*step, a, b, end], twice, "id-"))
        self.assertFalse(same_per_step([*step, a, b, end], [*step, a, end, b], "id-"))

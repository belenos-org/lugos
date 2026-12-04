# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The event fixtures of lugos.tools (ADR 0018, section 4).

Every fixture whose source is a test of the reference's tools is a `driver: "code"` fixture: its
scenario, ported from `scripts/conformance/scenarios/tools.ts`, builds its run here and records
it; the comparison reads only the fixture's expected lines.
"""

import json
from collections.abc import Awaitable, Callable, Mapping, Sequence
from pathlib import Path

from lugos.core import (
    AbortSignal,
    Agent,
    Budget,
    FinishPart,
    FinishReason,
    IdGen,
    Invalid,
    Issue,
    JsonValue,
    ModelStreamPart,
    TextDeltaPart,
    ToolCall,
    ToolContext,
    ToolError,
    Valid,
    define_agent,
    event_to_json,
    result_to_json,
)
from lugos.testing import OfflineAsyncTestCase, canonical, fake_model, fixed_clock, sequential_ids
from lugos.tools import (
    RetryPolicy,
    ToolInputSchema,
    agent_tool,
    define_tool,
    retrying,
    todo_tool,
)

EVENTS = Path(__file__).resolve().parents[4] / "conformance" / "fixtures" / "events"
SOURCE = "packages/tools/test/"


def read_fixture(path: Path) -> tuple[Mapping[str, JsonValue], list[JsonValue]]:
    """Return the header of a fixture and its other lines, parsed."""
    lines: list[JsonValue] = [
        json.loads(line) for line in path.read_text("utf-8").splitlines() if line
    ]
    header = lines[0]
    if not isinstance(header, dict):
        raise AssertionError(f"{path}: the header is not an object")
    return header, lines[1:]


def tools_fixtures() -> list[str]:
    """Every fixture whose source is a test of the reference's tools, by its path."""
    found: list[str] = []
    for path in sorted(EVENTS.glob("*/*.jsonl")):
        source = read_fixture(path)[0].get("source")
        if isinstance(source, str) and source.startswith(SOURCE):
            found.append(path.relative_to(EVENTS).as_posix())
    return found


def calls(*each: tuple[str, str, JsonValue]) -> list[ModelStreamPart]:
    """Return a reply that requests the given (call id, name, input) tool calls."""
    parts: list[ModelStreamPart] = [
        ToolCall(call_id=call_id, name=name, input=json.dumps(input, separators=(",", ":")))
        for call_id, name, input in each
    ]
    parts.append(FinishPart(finish_reason=FinishReason(unified="tool-calls")))
    return parts


def text(delta: str) -> list[ModelStreamPart]:
    """Return a text reply."""
    return [TextDeltaPart(delta=delta), FinishPart(finish_reason=FinishReason(unified="stop"))]


async def record(agent: Agent, input: str) -> list[JsonValue]:
    """Run the agent on `input`; return its events and its result line as JSON values."""
    run = agent.run(input)
    lines: list[JsonValue] = [event_to_json(event) async for event in run]
    lines.append({"result": result_to_json(await run.result)})
    return lines


def validate_trip(value: JsonValue) -> Valid[JsonValue] | Invalid:
    """Check a trip, as `plan_trip`'s validator: a string city, days defaulting to 1."""
    if isinstance(value, dict) and isinstance(city := value.get("city"), str):
        days = value.get("days")
        trip: JsonValue = {"city": city, "days": days if isinstance(days, (int, float)) else 1}
        return Valid(value=trip)
    return Invalid(issues=(Issue(message="city must be a string"),))


async def wrong_shape() -> list[JsonValue]:
    """define-a-tool-from-a-schema/wrong-shape."""

    def execute(trip: JsonValue, _ctx: ToolContext) -> str:
        assert isinstance(trip, dict)
        return f"{trip['days']} day(s) in {trip['city']}"

    plan_trip = define_tool(
        name="plan_trip",
        description="Plan a trip to a city.",
        input=ToolInputSchema(
            schema={
                "type": "object",
                "properties": {
                    "city": {"type": "string"},
                    "days": {"type": "integer", "default": 1},
                },
                "required": ["city"],
            },
            validate=validate_trip,
        ),
        effect="read",
        execute=execute,
    )
    agent = define_agent(
        name="planner",
        model=fake_model([calls(("call-1", "plan_trip", {"city": 3})), text("Here is your plan.")]),
        tools=[plan_trip],
        budget=Budget(max_steps=3),
        clock=fixed_clock(0, 1),
        ids=sequential_ids("id-"),
    )
    return await record(agent, "Plan a trip to Lyon.")


def validate_book(value: JsonValue) -> Valid[JsonValue] | Invalid:
    """Check a reservation, as the hand-written validator of `reserve`: a string book id."""
    if isinstance(value, dict) and isinstance(book_id := value.get("bookId"), str):
        book: JsonValue = {"bookId": book_id}
        return Valid(value=book)
    return Invalid(issues=(Issue(message="bookId must be a string"),))


async def failed_threw_then_value() -> list[JsonValue]:
    """retrying/failed-threw-then-value."""
    attempts: list[int] = []

    def execute(_input: JsonValue, _ctx: ToolContext) -> object:
        attempts.append(len(attempts) + 1)
        if len(attempts) == 1:
            return ToolError(code="tool_failed", message="the catalogue is busy")
        if len(attempts) == 2:
            raise ConnectionResetError("connection reset")
        return {"reserved": True, "attempts": len(attempts)}

    async def sleep(_ms: float, _signal: AbortSignal) -> None:
        pass

    reserve = define_tool(
        name="reserve",
        description="Reserve a book.",
        input=ToolInputSchema(
            schema={
                "type": "object",
                "properties": {"bookId": {"type": "string"}},
                "required": ["bookId"],
            },
            validate=validate_book,
        ),
        effect="external",
        idempotent=True,
        execute=execute,
    )
    policy = RetryPolicy(max_retries=3, delay_ms=lambda attempt: attempt * 100, sleep=sleep)
    agent = define_agent(
        name="library",
        model=fake_model([calls(("call-1", "reserve", {"bookId": "b-7"})), text("Reserved.")]),
        tools=[retrying(reserve, policy)],
        budget=Budget(max_steps=3),
        clock=fixed_clock(0, 1),
        ids=sequential_ids("id-"),
    )
    return await record(agent, "Reserve b-7.")


async def lists_and_parallel_calls() -> list[JsonValue]:
    """todo-tool/lists-and-parallel-calls."""
    three: JsonValue = [
        {"content": "Read the brief", "status": "completed"},
        {"content": "Draft the plan", "status": "in_progress"},
        {"content": "Send it", "status": "pending"},
    ]
    two: JsonValue = [
        {"content": "Draft the plan", "status": "completed"},
        {"content": "Send it", "status": "in_progress"},
    ]
    tool, middleware = todo_tool()
    turns = [
        calls(("c1", "write_todos", {"todos": three})),
        calls(("c2", "write_todos", {"todos": two})),
        calls(("c3", "write_todos", {"todos": []}), ("c4", "write_todos", {"todos": two})),
        calls(("c5", "write_todos", {"todos": [{"content": "Send it", "status": "done"}]})),
        text("Sent."),
    ]
    agent = define_agent(
        name="planner",
        instructions="Plan, then act.",
        model=fake_model(turns),
        tools=[tool],
        middleware=[middleware],
        budget=Budget(max_steps=6),
        clock=fixed_clock(0, 1),
        ids=sequential_ids("id-"),
    )
    return await record(agent, "Send the plan.")


async def child_ends_done() -> list[JsonValue]:
    """agent-tool/child-ends-done."""
    child_model = fake_model([text("done")])

    def child(ids: IdGen) -> Agent:
        return define_agent(name="child", model=child_model, budget=Budget(max_steps=4), ids=ids)

    delegate = agent_tool(name="delegate", description="Delegates.", effect="read", child=child)
    agent = define_agent(
        name="parent",
        model=fake_model([calls(("p1", "delegate", {"task": "Do it."})), text("Parent done.")]),
        tools=[delegate],
        budget=Budget(max_steps=4),
        clock=fixed_clock(0, 1),
        ids=sequential_ids("id-"),
    )
    return await record(agent, "Go.")


SCENARIOS: dict[str, Callable[[], Awaitable[list[JsonValue]]]] = {
    "agent-tool/child-ends-done.jsonl": child_ends_done,
    "define-a-tool-from-a-schema/wrong-shape.jsonl": wrong_shape,
    "retrying/failed-threw-then-value.jsonl": failed_threw_then_value,
    "todo-tool/lists-and-parallel-calls.jsonl": lists_and_parallel_calls,
}


def canonical_lines(lines: Sequence[JsonValue]) -> list[str]:
    """Each line in canonical form."""
    return [canonical(line) for line in lines]


class ToolsEventFixturesTest(OfflineAsyncTestCase):
    """The Python tools reproduce the reference's event fixtures."""

    async def test_code_fixtures(self) -> None:
        """FR-LANG9: given the driver: "code" fixtures of the tools, when the Python test builds
        each scenario as code, then each event and the final result line equal the fixture in
        canonical form, line by line for exact fixtures
        """
        self.assertEqual(sorted(SCENARIOS), tools_fixtures())
        for name, scenario in sorted(SCENARIOS.items()):
            with self.subTest(name):
                header, expected = read_fixture(EVENTS / name)
                self.assertEqual((header.get("driver"), header.get("order")), ("code", "exact"))
                self.assertEqual(canonical_lines(await scenario()), canonical_lines(expected))

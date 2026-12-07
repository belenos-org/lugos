# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Runs for the governance tests: the reference's `test/support/runs.ts`, and the fixture runs.

A fixture run is data (`scripts/conformance/wave3/runs.ts`): the agent's name and budget, stub
tools whose calls return a value or an error result, some needing approval, a `beforeTool` hook
deciding on one tool by name, the clock and the id prefix.
"""

import asyncio
from collections.abc import AsyncIterable, AsyncIterator, Mapping, Sequence
from dataclasses import dataclass
from typing import Literal, Never, get_args

from lugos.core import (
    AbortSignal,
    Agent,
    AgentEvent,
    ApprovalStore,
    Budget,
    Conversation,
    ConversationStore,
    Decision,
    Deny,
    FinishPart,
    FinishReason,
    Interrupted,
    JournalEntry,
    JsonValue,
    Middleware,
    ModelRequest,
    ModelStreamPart,
    Proceed,
    RunResult,
    RunStore,
    Save,
    SavePort,
    StepContext,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolCallPart,
    ToolContext,
    ToolError,
    ToolErrorCode,
    define_agent,
    stream_part_from_json,
)
from lugos.core import (
    Approved as ApprovedAnswer,
)
from lugos.hitl import (
    AnswerInput,
    ApprovalDesk,
    DurableRuns,
    RecordOptions,
    ResumeReady,
    create_approvals,
)
from lugos.testing import fake_model, fixed_clock, sequential_ids

DAY = 86_400_000
LEASE_MS = 1_000


class MovableClock:
    """A clock that reads its time until the test sets another."""

    def __init__(self, start: int) -> None:
        """Start at `start`."""
        self.time = start

    def now(self) -> int:
        """Return the time set."""
        return self.time


def write_tool(name: str, executed: list[object] | None = None) -> Tool[object]:
    """Return a `write` tool that needs approval and records each input it executes with."""
    done = [] if executed is None else executed

    def execute(input: object, _ctx: ToolContext) -> object:
        done.append(input)
        return f"{name} done"

    return Tool(
        name=name,
        description=f"Runs {name}.",
        input_schema={"type": "object"},
        effect="write",
        needs_approval=True,
        execute=execute,
    )


def call_turn(names: Sequence[str], input: str = "{}") -> list[ModelStreamPart]:
    """Return a model reply that calls each tool of `names` once, with `input`."""
    calls: list[ModelStreamPart] = [
        ToolCallPart(call_id=f"call-{index}", name=name, input=input)
        for index, name in enumerate(names, 1)
    ]
    return [*calls, FinishPart(finish_reason=FinishReason(unified="tool-calls"))]


def text_turn(text: str) -> list[ModelStreamPart]:
    """Return a model reply that ends the run with `text`."""
    return [TextDeltaPart(delta=text), FinishPart(finish_reason=FinishReason(unified="stop"))]


async def collect(events: AsyncIterable[AgentEvent]) -> list[AgentEvent]:
    """Return every event of a run."""
    return [event async for event in events]


def interrupts_in(events: Sequence[AgentEvent]) -> list[Interrupted]:
    """Return the `interrupt` events of a run."""
    return [event for event in events if isinstance(event, Interrupted)]


def scripted(
    tools: Sequence[Tool[Never]],
    script: Sequence[Sequence[ModelStreamPart]],
    clock: MovableClock,
    prefix: str,
    middleware: Sequence[Middleware] = (),
) -> Agent:
    """Return an agent named `assistant` over `tools`, following `script`, ids `<prefix>1`, …"""
    return define_agent(
        name="assistant",
        model=fake_model(script),
        tools=tools,
        middleware=middleware,
        budget=Budget(max_steps=4),
        clock=clock,
        ids=sequential_ids(prefix),
    )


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


class Scripted:
    """A scripted model: each model call yields the next turn; a call past the turns raises."""

    def __init__(self, model_id: str, turns: Sequence[Sequence[ModelStreamPart]]) -> None:
        """Keep the id and the turns."""
        self.id = model_id
        self._turns = turns
        self._calls = 0

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Yield the next turn."""
        self._calls += 1
        if self._calls > len(self._turns):
            raise RuntimeError(f"unscripted model call {self._calls}")
        for part in self._turns[self._calls - 1]:
            yield part


def _stub(tool: Mapping[str, JsonValue]) -> Tool[object]:
    calls = {key: as_object(value) for key, value in as_object(tool["calls"]).items()}

    def execute(_input: object, ctx: ToolContext) -> object:
        call = calls.get(ctx.call_id)
        if call is None:
            raise RuntimeError(f"no outcome for call {ctx.call_id}")
        if "value" in call:
            return call["value"]
        error = as_object(call["error"])
        codes = get_args(ToolErrorCode)
        code = codes[codes.index(as_str(error["code"]))]
        return ToolError(code=code, message=as_str(error["message"]))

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
        needs_approval=tool.get("needsApproval") is True,
        execute=execute,
    )


def _decide(decision: Mapping[str, JsonValue]) -> Middleware:
    name, decided = as_str(decision["toolName"]), as_object(decision["decision"])
    # The fixtures' decisions are denials (`scripts/conformance/wave3/audit.ts`).
    if decided["kind"] != "deny":
        raise AssertionError(f"expected a denial, got {decided!r}")
    deny = Deny(reason=as_str(decided["reason"]))

    def before_tool(_ctx: StepContext, call: ToolCall) -> Decision:
        return deny if call.name == name else Proceed()

    return Middleware(before_tool=before_tool)


def agent_of(
    agent: Mapping[str, JsonValue],
    model_id: str,
    turns: JsonValue,
    prefix: str,
) -> Agent:
    """Return the agent of a fixture's `setup.agent`, with the scripted `turns` and ids prefix."""
    clock = as_object(agent["clock"])
    scripted_turns = [
        [stream_part_from_json(part) for part in as_list(turn)] for turn in as_list(turns)
    ]
    return define_agent(
        name=as_str(agent["name"]),
        model=Scripted(model_id, scripted_turns),
        tools=[_stub(as_object(tool)) for tool in as_list(agent["tools"])],
        middleware=[_decide(as_object(each)) for each in as_list(agent.get("decisions", []))],
        budget=Budget(max_steps=as_int(as_object(agent["budget"])["maxSteps"])),
        clock=fixed_clock(as_int(clock["start"]), as_int(clock["step"])),
        ids=sequential_ids(prefix),
    )


@dataclass(frozen=True, slots=True, kw_only=True)
class Approved:
    """An approved run: its desk, run id, request id and result."""

    desk: ApprovalDesk
    run_id: str
    request_id: str
    result: RunResult


async def approved_run(
    *,
    runs: RunStore,
    approvals: ApprovalStore,
    conversations: ConversationStore,
    clock: MovableClock,
    prefix: str,
    conversation_id: str,
    input: str = "Send hello.",
) -> Approved:
    """Run `input` durably through a desk on the stores: it calls `send`, is interrupted, recorded,
    approved by `ana` and resumed to its end, appending one exchange to `conversation_id`.
    """
    leases = DurableRuns(store=runs, ids=sequential_ids(f"{prefix}lease-"), lease_ms=LEASE_MS)
    desk = create_approvals(store=approvals, clock=clock, runs=leases)
    first = scripted([write_tool("send")], [call_turn(["send"])], clock, prefix)
    conversation = Conversation(store=conversations, id=conversation_id)
    asked = interrupts_in(
        await collect(first.run(input, durable=desk.durable_run(), conversation=conversation))
    )
    await desk.record(asked, RecordOptions(assignees=["ana"], ttl_ms=DAY))
    interrupt = asked[0]
    request_id = interrupt.request.request_id
    await desk.answer(request_id, AnswerInput(actor="ana", answer=ApprovedAnswer()))
    ready = await desk.resume_options(interrupt.state.run_id)
    if not isinstance(ready, ResumeReady):
        raise AssertionError(f"not ready: {ready!r}")
    second = scripted([write_tool("send")], [text_turn("Sent.")], clock, f"{prefix}r-")
    result = await second.run(
        resume=ready.resume,
        approvals=ready.approvals,
        durable=ready.durable,
        conversation=Conversation(store=conversations),
    ).result
    return Approved(desk=desk, run_id=interrupt.state.run_id, request_id=request_id, result=result)


class KilledAfter:
    """`port`, in a process that dies after the save `point`: every later save never answers.

    `killed` is set at the first save after `point`.
    """

    def __init__(self, port: SavePort, point: str) -> None:
        """Wrap `port`."""
        self._port, self._point, self._dead = port, point, False
        self.killed = asyncio.Event()

    @property
    def journal(self) -> Sequence[JournalEntry]:
        """The wrapped port's journal."""
        return self._port.journal

    async def save(self, save: Save) -> Literal["ok", "lost"]:
        """Apply the save, unless the process died; never answer once it did."""
        if self._dead:
            self.killed.set()
            await asyncio.Event().wait()
        self._dead = save.point == self._point
        return await self._port.save(save)


async def recovered_run(
    *,
    runs: RunStore,
    approvals: ApprovalStore,
    conversations: ConversationStore,
    clock: MovableClock,
    input: str,
) -> RunResult:
    """Run `send` durably through a desk on the stores; kill it after its `reply` save point.

    Recover it once its lease expired, interrupted, approved by `ana` and resumed to its end, with
    one exchange appended to conversation `c1`. Return the final result.
    """
    leases = DurableRuns(store=runs, ids=sequential_ids("lease-"), lease_ms=LEASE_MS)
    desk = create_approvals(store=approvals, clock=clock, runs=leases)
    tools = [write_tool("send")]
    port = KilledAfter(desk.durable_run(), "reply")
    dying = scripted(tools, [call_turn(["send"])], clock, "run-")
    conversation = Conversation(store=conversations, id="c1")
    task = asyncio.create_task(collect(dying.run(input, durable=port, conversation=conversation)))
    await port.killed.wait()
    task.cancel()
    stranded = await runs.load("run-1")
    assert stranded is not None and stranded.lease is not None
    clock.time = stranded.lease.expires_at
    recovering = await desk.resume_options("run-1")
    if not isinstance(recovering, ResumeReady):
        raise AssertionError(f"not recovered: {recovering!r}")
    asked = interrupts_in(
        await collect(
            scripted(tools, [], clock, "p2-").run(
                resume=recovering.resume,
                approvals=recovering.approvals,
                durable=recovering.durable,
                conversation=Conversation(store=conversations),
            )
        )
    )
    await desk.record(asked, RecordOptions(assignees=["ana"], ttl_ms=DAY))
    request_id = asked[0].request.request_id
    await desk.answer(request_id, AnswerInput(actor="ana", answer=ApprovedAnswer()))
    ready = await desk.resume_options("run-1")
    if not isinstance(ready, ResumeReady):
        raise AssertionError(f"not ready: {ready!r}")
    return (
        await scripted(tools, [text_turn("Sent.")], clock, "p3-")
        .run(
            resume=ready.resume,
            approvals=ready.approvals,
            durable=ready.durable,
            conversation=Conversation(store=conversations),
        )
        .result
    )

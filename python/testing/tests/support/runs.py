# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The run fixtures' two processes, ported from `scripts/conformance/runs.ts` (ADR 0018, section 5).

The writing process runs a case as a new durable run up to its interrupt, its kill point or its
abort, and gives the record its run store then holds. The resumed process loads a record into
fresh stores and resumes, recovers or reloads it as a second process would. The save port is the
suite's own (`resume.json`'s schema states its semantics), over any run store.
"""

import asyncio
import json
from collections.abc import AsyncIterator, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal, get_args

from lugos.core import (
    UNSET,
    AbortController,
    AbortSignal,
    Agent,
    ApprovalAnswer,
    Budget,
    ContentPart,
    Conversation,
    ConversationExchange,
    ConversationStore,
    Decision,
    Deny,
    Elicitation,
    FilePart,
    Guide,
    ImagePart,
    Interrupt,
    JournalEntry,
    JsonValue,
    Lease,
    Middleware,
    ModelRequest,
    ModelStreamPart,
    Proceed,
    RunHandle,
    RunInput,
    RunRecord,
    RunResult,
    RunStore,
    RunWrite,
    Save,
    SaveEnd,
    SaveEntry,
    SaveState,
    TextPart,
    Tool,
    ToolContext,
    ToolElicitation,
    ToolError,
    ToolErrorCode,
    approval_answer_from_json,
    define_agent,
    event_to_json,
    part_from_json,
    part_to_json,
    result_to_json,
    stream_part_from_json,
    tool_content,
)
from lugos.testing import canonical, fixed_clock, sequential_ids

from .stores import MapRunStore, MemoryConversationStore

RUNS = Path(__file__).resolve().parents[4] / "conformance" / "fixtures" / "runs"
"""The run fixtures, one folder per case."""
MEDIA_RUNS = RUNS.parent / "media" / "runs"
"""The two media cases in the run-fixture form (M21, ADR 0026 §6), outside the list of `RUNS`."""
RETRIES = RUNS.parent / "retries"
"""The calls that run again (ADR 0008 §4, amended on 12 December 2026), outside that list too."""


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


def read_json(path: Path) -> JsonValue:
    """Parse one JSON file."""
    parsed: JsonValue = json.loads(path.read_text("utf-8"))
    return parsed


def exchange_to_json(exchange: ConversationExchange) -> JsonValue:
    """Return the reference's JSON form of a conversation exchange."""
    given = exchange.input
    input: JsonValue = given if isinstance(given, str) else [part_to_json(p) for p in given]
    return {"runId": exchange.run_id, "input": input, "output": exchange.output}


def exchange_from_json(value: JsonValue) -> ConversationExchange:
    """Read a conversation exchange."""
    item = as_object(value)
    given = item["input"]
    input: RunInput = given if isinstance(given, str) else tuple(map(_content_part, as_list(given)))
    return ConversationExchange(run_id=as_str(item["runId"]), input=input, output=item["output"])


def _content_part(value: JsonValue) -> ContentPart:
    part = part_from_json(value)
    if not isinstance(part, (TextPart, ImagePart, FilePart)):
        raise AssertionError(f"expected a content part, got {value!r}")
    return part


@dataclass(kw_only=True)
class Execution:
    """One execution of a stub tool, as the tool recorded it."""

    tool: str
    call_id: str
    key: str
    answer: JsonValue | None = None


@dataclass(kw_only=True)
class Process:
    """What one process observed: its events, its executions and the order of its moments."""

    events: list[JsonValue] = field(default_factory=lambda: [])
    executions: list[Execution] = field(default_factory=lambda: [])
    log: list[str] = field(default_factory=lambda: [])
    late: list[asyncio.Event] = field(default_factory=lambda: [])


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


class Error(Exception):
    """A scripted error: its name, which the model reads, is that of the reference."""


def stub_tools(
    setup: Mapping[str, JsonValue],
    segment: Mapping[str, JsonValue],
    process: Process,
    abort: AbortController,
) -> list[Tool[object]]:
    """Return the stub tools of one process, which record each execution.

    A call carrying `abort` fires the run's signal as it starts, then settles only once the test
    releases it, after the run's result has resolved.
    """
    calls = {key: as_object(value) for key, value in as_object(segment["calls"]).items()}

    def stub(tool: Mapping[str, JsonValue]) -> Tool[object]:
        name = as_str(tool["name"])

        async def execute(_input: object, ctx: ToolContext) -> object:
            call = calls.get(ctx.call_id)
            if call is None:
                raise RuntimeError(f"no outcome for call {ctx.call_id}")
            process.executions.append(
                Execution(
                    tool=name,
                    call_id=ctx.call_id,
                    key=ctx.idempotency_key,
                    answer=None if ctx.answer is UNSET else ctx.answer,
                )
            )
            if call.get("abort") is True:
                process.log.append(f"execute {name}")
                late = asyncio.Event()
                process.late.append(late)
                abort.abort()
                await late.wait()
                process.log.append(f"settled {name}")
            if "value" in call:
                return call["value"]
            if "content" in call:
                parts = tuple(map(_content_part, as_list(call["content"])))
                return tool_content(parts, call["output"])
            if "error" in call:
                error = as_object(call["error"])
                codes = get_args(ToolErrorCode)
                code = as_str(error["code"])
                if code not in codes:
                    raise AssertionError(f"expected a tool error code, got {code!r}")
                return ToolError(code=codes[codes.index(code)], message=as_str(error["message"]))
            if "elicitation" in call:
                asked = as_object(call["elicitation"])
                return ToolElicitation(
                    elicitation=Elicitation(
                        message=as_str(asked["message"]),
                        requested_schema=dict(as_object(asked["requestedSchema"])),
                    ),
                    carry=call["carry"] if "carry" in call else None,
                )
            raise Error(as_str(call["throw"]))

        match tool["effect"]:
            case "read" | "write" | "external" as effect:
                pass
            case other:
                raise AssertionError(f"expected an effect, got {other!r}")
        return Tool(
            name=name,
            description=as_str(tool["description"]),
            input_schema=dict(as_object(tool["inputSchema"])),
            effect=effect,
            execute=execute,
            idempotent=tool.get("idempotent") is True,
            needs_approval=tool.get("needsApproval") is True,
        )

    # A resumed process may have its own tools, when a deployment removed or changed some.
    return [stub(as_object(tool)) for tool in as_list(segment.get("tools", setup["tools"]))]


def _decision(value: Mapping[str, JsonValue]) -> Decision:
    """Read what a process's `beforeTool` hook decides about one call."""
    if value["kind"] == "guide":
        return Guide(feedback=as_str(value["feedback"]))
    reason = as_str(value["reason"])
    return Deny(reason=reason) if value["kind"] == "deny" else Interrupt(reason=reason)


def agent_of(
    setup: Mapping[str, JsonValue], segment: Mapping[str, JsonValue], tools: list[Tool[object]]
) -> Agent:
    """Return the agent of one process, with a scripted model and the segment's clock and ids."""
    agent = as_object(setup["agent"])
    budget = as_object(agent["budget"])
    clock = as_object(segment["clock"])
    instructions = agent.get("instructions")
    turns = [
        [stream_part_from_json(part) for part in as_list(turn)]
        for turn in as_list(segment["turns"])
    ]
    decisions = {
        call_id: _decision(as_object(decision))
        for call_id, decision in as_object(segment.get("beforeTool", {})).items()
    }
    end_on = segment.get("endOn")
    hook = Middleware(before_tool=lambda _ctx, call: decisions.get(call.call_id, Proceed()))
    return define_agent(
        middleware=[hook] if decisions else [],
        name=as_str(agent["name"]),
        instructions=None if instructions is None else as_str(instructions),
        model=Scripted(as_str(setup["model"]), turns),
        tools=tools,
        end_on=None if end_on is None else as_str(end_on),
        max_parallel_tools=as_int(agent.get("maxParallelTools", 4)),
        budget=Budget(max_steps=as_int(budget["maxSteps"])),
        clock=fixed_clock(as_int(clock["start"]), as_int(clock["step"])),
        ids=sequential_ids(as_str(as_object(segment["ids"])["prefix"])),
    )


class LeaseClock:
    """The lease clock of one process: `start`, then `step` more at each reading."""

    def __init__(self, clock: Mapping[str, JsonValue]) -> None:
        """Read the clock's start and step."""
        self._clock = fixed_clock(as_int(clock["start"]), as_int(clock["step"]))

    def now(self) -> int:
        """Return the next reading."""
        return self._clock.now()


def _write_of(save: SaveState | SaveEntry | SaveEnd, expires_at: int) -> RunWrite:
    match save:
        case SaveEntry(entry=entry):
            return RunWrite(entry=entry, expires_at=expires_at)
        case SaveState(point="interrupt", state=state):
            return RunWrite(state=state, status="interrupted", expires_at=None)
        case SaveEnd(state=state, end=end):
            return RunWrite(state=state, status="ended", end=end, expires_at=None)
        case SaveState(state=state):
            return RunWrite(state=state, expires_at=expires_at)


class SuiteSavePort:
    """The save port of one process over a run store, as `resume.json`'s schema states it.

    A new run's port (no `run_id`) creates the record at its created save, at the lease's version,
    under the lease; every later save writes under the lease and renews it to the lease clock's now
    plus `lease_ms`, except the interrupt and end saves, which release it. A resumed run's port
    refuses a created save.
    """

    def __init__(
        self,
        store: RunStore,
        lease_ms: int,
        clock: LeaseClock,
        owner: str,
        version: int,
        journal: Sequence[JournalEntry],
        run_id: str | None = None,
    ) -> None:
        """Keep the store, the lease and the journal the run starts with."""
        self._store, self._lease_ms, self._clock = store, lease_ms, clock
        self._owner, self._version, self._journal, self._id = owner, version, journal, run_id

    @property
    def journal(self) -> Sequence[JournalEntry]:
        """The journal the run starts with."""
        return self._journal

    async def save(self, save: Save) -> Literal["ok", "lost"]:
        """Execute one save point."""
        expires_at = self._clock.now() + self._lease_ms
        if not (isinstance(save, SaveState) and save.point == "created"):
            if self._id is None:
                return "lost"
            update = _write_of(save, expires_at)
            return await self._store.write(self._id, self._owner, self._version, update)
        if self._id is not None:
            return "lost"
        self._id = save.state.run_id
        record = RunRecord(
            run_id=self._id,
            state=save.state,
            status="running",
            version=self._version,
            lease=Lease(owner=self._owner, expires_at=expires_at),
            journal=(),
        )
        return "ok" if await self._store.create(record) == "ok" else "lost"


class Killable:
    """A save port that dies right after its first save at the kill point: later saves are lost."""

    def __init__(self, port: SuiteSavePort, kill: str | None) -> None:
        """Wrap `port`."""
        self._port, self._kill, self._killed = port, kill, False

    @property
    def journal(self) -> Sequence[JournalEntry]:
        """The wrapped port's journal."""
        return self._port.journal

    async def save(self, save: Save) -> Literal["ok", "lost"]:
        """Save through the wrapped port until the kill point has passed."""
        if self._killed:
            return "lost"
        answer = await self._port.save(save)
        if save.point == self._kill:
            self._killed = True
        return answer


async def drive(run: RunHandle, process: Process) -> RunResult:
    """Consume a run's events and its result, logging the moment its result resolved."""
    async for event in run:
        process.events.append(event_to_json(event))
    result = await run.result
    process.log.append("result")
    return result


async def conversation_store(
    store: ConversationStore, conversation_id: str, exchanges: Sequence[JsonValue]
) -> ConversationStore:
    """Append `exchanges` to `store` under `conversation_id`."""
    for exchange in exchanges:
        await store.append(conversation_id, exchange_from_json(exchange))
    return store


async def conversation_of(store: ConversationStore, conversation_id: str) -> JsonValue:
    """Return the conversation file of `conversation_id`: its id and every exchange."""
    exchanges = await store.load(conversation_id, 2**53 - 1)
    return {"id": conversation_id, "exchanges": [exchange_to_json(each) for each in exchanges]}


@dataclass(kw_only=True)
class Written:
    """What the writing process leaves: the record, the conversation and what it observed."""

    record: RunRecord
    conversation: JsonValue | None
    result: RunResult
    process: Process


async def write_record(
    setup: Mapping[str, JsonValue],
    store: RunStore | None = None,
    conversations: ConversationStore | None = None,
) -> Written:
    """Run the writing process: a new durable run of the case's input through the suite's save
    port, which dies after its kill point.
    """
    write = as_object(setup["write"])
    lease = as_object(write["lease"])
    runs: RunStore = MapRunStore() if store is None else store
    held = as_object(setup["conversation"]) if "conversation" in setup else None
    conversation: Conversation | None = None
    if held is not None:
        thread = MemoryConversationStore() if conversations is None else conversations
        conversation_id = as_str(held["id"])
        await conversation_store(thread, conversation_id, as_list(held["history"]))
        conversation = Conversation(store=thread, id=conversation_id)
    port = SuiteSavePort(
        runs,
        as_int(as_object(setup["lease"])["ms"]),
        LeaseClock(as_object(lease["clock"])),
        as_str(lease["owner"]),
        0,
        (),
    )
    kill = write.get("kill")
    durable = Killable(port, None if kill is None else as_str(kill))
    controller = AbortController()
    process = Process()
    agent = agent_of(setup, write, stub_tools(setup, write, process, controller))
    given = write["input"]
    input: RunInput = given if isinstance(given, str) else tuple(map(_content_part, as_list(given)))
    run = agent.run(
        input,
        signal=controller.signal,
        durable=durable,
        conversation=conversation,
    )
    result = await drive(run, process)
    for late in process.late:
        late.set()
    # Any save the late outcome could still cause has had its turn.
    for _ in range(10):
        await asyncio.sleep(0)
    started = next(
        (as_object(event) for event in process.events if as_object(event)["type"] == "run.started"),
        None,
    )
    if started is None:
        raise AssertionError("the writing run did not start")
    record = await runs.load(as_str(started["runId"]))
    if record is None:
        raise AssertionError(f"the store holds no record of {started['runId']}")
    return Written(
        record=record,
        conversation=None
        if conversation is None or conversation.id is None
        else await conversation_of(conversation.store, conversation.id),
        result=result,
        process=process,
    )


def _approvals_for(
    record: RunRecord, answers: Mapping[str, JsonValue]
) -> dict[str, ApprovalAnswer]:
    approvals: dict[str, ApprovalAnswer] = {}
    for request in record.state.approvals:
        if request.call is not None and request.call.call_id in answers:
            approvals[request.request_id] = approval_answer_from_json(answers[request.call.call_id])
    return approvals


@dataclass(kw_only=True)
class Resumed:
    """What the resumed process leaves: its canonical lines, the record and the conversation."""

    lines: list[str]
    record: RunRecord
    conversation: JsonValue | None
    process: Process


async def resume_record(
    setup: Mapping[str, JsonValue],
    store: RunStore,
    run_id: str,
    conversations: ConversationStore | None = None,
    conversation_id: str | None = None,
) -> Resumed:
    """Run the resumed process: for each round of answers, acquire the lease of the record `store`
    holds and resume its state under it, until a round does not end interrupted or the store
    refuses the lease.
    """
    resume = as_object(setup["resume"])
    lease = as_object(resume["lease"])
    lease_ms = as_int(as_object(setup["lease"])["ms"])
    clock = LeaseClock(as_object(lease["clock"]))
    owner = as_str(lease["owner"])
    process = Process()
    agent = agent_of(setup, resume, stub_tools(setup, resume, process, AbortController()))
    result: RunResult | None = None
    for answers in as_list(resume["answers"]):
        current = await store.load(run_id)
        if current is None:
            break
        now = clock.now()
        acquired = await store.acquire(
            run_id, current.version, Lease(owner=owner, expires_at=now + lease_ms), now
        )
        if acquired is None or acquired[0] != "ok":
            break
        held = acquired[1]
        durable = SuiteSavePort(store, lease_ms, clock, owner, held.version, held.journal, run_id)
        run = agent.run(
            resume=held.state,
            approvals=_approvals_for(held, as_object(answers)),
            durable=durable,
            conversation=None if conversations is None else Conversation(store=conversations),
        )
        result = await drive(run, process)
        if result.stop_reason != "interrupted":
            break
    final = await store.load(run_id)
    if final is None:
        raise AssertionError(f"the store lost the record of {run_id}")
    lines = (
        []
        if result is None
        else [
            *(canonical(event) for event in process.events),
            canonical({"result": result_to_json(result)}),
        ]
    )
    return Resumed(
        lines=lines,
        record=final,
        conversation=None
        if conversations is None or conversation_id is None
        else await conversation_of(conversations, conversation_id),
        process=process,
    )

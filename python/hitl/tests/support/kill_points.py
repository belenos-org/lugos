# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The kill-point harness (ADR 0008, section 11), the reference's `support/kill-points.ts`.

A JSON database shared by processes, the scenario's ports, and a boundary before and after every
port call where a process can be killed (its call never returns) or paused (it waits for `wake`).
Test-only.
"""

import asyncio
import json
from collections.abc import AsyncIterable, AsyncIterator, Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from typing import Literal, Never, TypeVar

from lugos.core import (
    AbortSignal,
    Agent,
    AgentEvent,
    ApprovalRecord,
    ApprovalUpdate,
    ApprovalWrite,
    AssistantMessage,
    Budget,
    Clock,
    ConversationExchange,
    Decision,
    ErrorEnd,
    FinishPart,
    FinishReason,
    IdGen,
    JournalEntry,
    JsonValue,
    Lease,
    Middleware,
    ModelRequest,
    ModelStreamPart,
    Proceed,
    ReportedUsage,
    RunClaim,
    RunEnd,
    RunFailed,
    RunFinished,
    RunInput,
    RunRecord,
    RunWrite,
    Save,
    SavePort,
    SerializedRunState,
    StepContext,
    StopEnd,
    StoredRun,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolMessage,
    ToolResult,
    Usage,
    UsageReported,
    define_agent,
    part_to_json,
    run_record_from_json,
    run_record_to_json,
)
from lugos.hitl import MemoryApprovalStore

T = TypeVar("T")

CommandKind = Literal[
    "call-model",
    "consult",
    "run-tools",
    "load-conversation",
    "append-conversation",
    "save",
    "store",
]
"""The kind of shell command a port call serves; `store` is a desk's own store call."""

AGENT = "publisher"
INPUT = "Publish the review and notify the subscribers."
THREAD = "thread-1"
ANSWER = "Published and notified."


@dataclass(frozen=True, slots=True, kw_only=True)
class Boundary:
    """One side of one port call: before it reaches the port, or after it answered."""

    side: Literal["before", "after"]
    command: CommandKind
    port: str
    """`model`, a hook name, `execute:<tool>`, `save:<point>` or `<store>.<method>`."""


@dataclass(frozen=True, slots=True, kw_only=True)
class Stop:
    """Kills (the call never returns) or pauses (it waits for `wake`) a process at boundary `at`."""

    kind: Literal["kill", "pause"]
    at: int


@dataclass(kw_only=True)
class Database:
    """Everything the processes share, as JSON text only: run records, approvals, conversations."""

    runs: dict[str, str] = field(default_factory=lambda: {})
    approvals: str = json.dumps({"runs": [], "records": []})
    conversations: dict[str, str] = field(default_factory=lambda: {})
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    """Serializes the approval store's read, change and write cycles."""


@dataclass(kw_only=True)
class World:
    """The world outside the processes: what the model was asked and what the tools did."""

    requests: list[ModelRequest] = field(default_factory=lambda: [])
    published: list[str] = field(default_factory=lambda: [])
    """The idempotency key of each `publish` execution, in order."""
    sent: list[str] = field(default_factory=lambda: [])
    """Every key the fake service behind `notify` was sent."""
    effects: set[str] = field(default_factory=lambda: set())
    """One effect per key of the fake service."""


def read_record(db: Database, run_id: str) -> RunRecord | None:
    """Return the run record the database holds, parsed from its text."""
    text = db.runs.get(run_id)
    return None if text is None else run_record_from_json(json.loads(text))


class JsonRunStore:
    """A run store over the database's text: each method reads, decides and writes in one turn."""

    def __init__(self, db: Database) -> None:
        """Use `db`."""
        self._db = db

    def _keep(self, record: RunRecord) -> None:
        self._db.runs[record.run_id] = json.dumps(run_record_to_json(record))

    async def create(self, record: RunRecord) -> Literal["ok", "conflict"]:
        """Store a new record."""
        if record.run_id in self._db.runs:
            return "conflict"
        self._keep(record)
        return "ok"

    async def load(self, run_id: str) -> RunRecord | None:
        """Return the record."""
        return read_record(self._db, run_id)

    async def acquire(
        self, run_id: str, version: int, lease: Lease, now: int
    ) -> tuple[Literal["ok", "conflict"], RunRecord] | None:
        """Take the lease."""
        record = read_record(self._db, run_id)
        if record is None:
            return None
        free = record.lease is None or record.lease.expires_at <= now
        if record.version != version or record.status == "ended" or not free:
            return ("conflict", record)
        acquired = RunRecord(
            run_id=record.run_id,
            state=record.state,
            status="running",
            version=version + 1,
            lease=lease,
            journal=record.journal,
            end=record.end,
        )
        self._keep(acquired)
        return ("ok", acquired)

    async def write(
        self, run_id: str, owner: str, version: int, update: RunWrite
    ) -> Literal["ok", "lost"]:
        """Write under the lease."""
        record = read_record(self._db, run_id)
        if (
            record is None
            or record.status == "ended"
            or record.lease is None
            or record.lease.owner != owner
            or record.version != version
        ):
            return "lost"
        entry = update.entry
        journal = record.journal
        if entry is not None:
            if any(each.key == entry.key for each in journal):
                journal = tuple(entry if each.key == entry.key else each for each in journal)
            else:
                journal = (*journal, entry)
        expires_at = update.expires_at
        self._keep(
            RunRecord(
                run_id=record.run_id,
                state=record.state if update.state is None else update.state,
                status=record.status if update.status is None else update.status,
                version=record.version,
                lease=None if expires_at is None else Lease(owner=owner, expires_at=expires_at),
                journal=journal,
                end=record.end if update.end is None else update.end,
            )
        )
        return "ok"


class JsonApprovalStore:
    """An approval store that parses the database's text at each call and writes it back."""

    def __init__(self, db: Database) -> None:
        """Use `db`."""
        self._db = db

    async def _using(self, work: Callable[[MemoryApprovalStore], Awaitable[T]]) -> T:
        async with self._db.lock:
            store = MemoryApprovalStore.from_json(json.loads(self._db.approvals))
            value = await work(store)
            self._db.approvals = json.dumps(store.to_json())
            # Values are frozen dataclasses: no reference to the store's rows leaves it.
            return value

    async def save_run(self, run_id: str, state: SerializedRunState) -> None:
        """Delegate."""
        await self._using(lambda store: store.save_run(run_id, state))

    async def load_run(self, run_id: str) -> StoredRun | None:
        """Delegate."""
        return await self._using(lambda store: store.load_run(run_id))

    async def claim_run(self, run_id: str, version: int) -> RunClaim | None:
        """Delegate."""
        return await self._using(lambda store: store.claim_run(run_id, version))

    async def put(self, record: ApprovalRecord) -> ApprovalWrite:
        """Delegate."""
        return await self._using(lambda store: store.put(record))

    async def get(self, request_id: str) -> ApprovalRecord | None:
        """Delegate."""
        return await self._using(lambda store: store.get(request_id))

    async def answer(
        self, request_id: str, version: int, update: ApprovalUpdate
    ) -> ApprovalWrite | None:
        """Delegate."""
        return await self._using(lambda store: store.answer(request_id, version, update))

    async def pending_for(self, assignee: str | None = None) -> Sequence[ApprovalRecord]:
        """Delegate."""
        return await self._using(lambda store: store.pending_for(assignee))

    async def for_run(self, run_id: str) -> Sequence[ApprovalRecord]:
        """Delegate."""
        return await self._using(lambda store: store.for_run(run_id))


class JsonConversationStore:
    """A conversation store over the database's text, keeping one exchange per run id."""

    def __init__(self, db: Database) -> None:
        """Use `db`."""
        self._db = db

    def _read(self, conversation_id: str) -> list[ConversationExchange]:
        rows = json.loads(self._db.conversations.get(conversation_id, "[]"))
        return [
            ConversationExchange(run_id=row["runId"], input=row["input"], output=row["output"])
            for row in rows
        ]

    async def load(self, conversation_id: str, last: int) -> Sequence[ConversationExchange]:
        """Return the last `last` exchanges."""
        return self._read(conversation_id)[-last:]

    async def append(self, conversation_id: str, exchange: ConversationExchange) -> None:
        """Append, unless the conversation holds the run."""
        stored = self._read(conversation_id)
        if any(each.run_id == exchange.run_id for each in stored):
            return
        rows: list[JsonValue] = [
            {"runId": each.run_id, "input": _input(each.input), "output": each.output}
            for each in [*stored, exchange]
        ]
        self._db.conversations[conversation_id] = json.dumps(rows)


def _input(input: RunInput) -> JsonValue:
    """Return a run input's JSON form: a text, or the parts with their tags."""
    return input if isinstance(input, str) else [part_to_json(part) for part in input]


def exchanges_of(db: Database) -> list[str]:
    """Return the run ids of the exchanges of the scenario's conversation."""
    return [row["runId"] for row in json.loads(db.conversations.get(THREAD, "[]"))]


def recorded_runs(db: Database) -> list[str]:
    """Return the run id of each approval record the database holds."""
    return [row["runId"] for row in json.loads(db.approvals)["records"]]


def _reply_to(request: ModelRequest) -> list[ModelStreamPart]:
    """Step 1 calls the three tools in one batch; step 2 answers."""
    usage = ReportedUsage(input_tokens=10, output_tokens=5)
    if request.messages and isinstance(request.messages[-1], ToolMessage):
        return [
            TextDeltaPart(delta=ANSWER),
            FinishPart(finish_reason=FinishReason(unified="stop"), usage=usage),
        ]
    return [
        ToolCall(call_id="c-search", name="search", input='{"q":"review"}'),
        ToolCall(call_id="c-publish", name="publish", input='{"id":"review-1"}'),
        ToolCall(call_id="c-notify", name="notify", input='{"list":"subscribers"}'),
        FinishPart(finish_reason=FinishReason(unified="tool-calls"), usage=usage),
    ]


class Process:
    """One process: its boundaries, and the ports it reaches through them."""

    def __init__(self, db: Database, world: World, stop: Stop | None = None) -> None:
        """Start a process over the database and the world, stopped at `stop` when given."""
        self.boundaries: list[Boundary] = []
        self.halted = asyncio.Event()
        """Set once the process reached its stop boundary."""
        self._latch = asyncio.Event()
        self._stuck: list[asyncio.Future[None]] = []
        self._stop = stop
        self.world = world
        self.runs = _BoundRuns(self, JsonRunStore(db))
        self.approvals = _BoundApprovals(self, JsonApprovalStore(db))
        self.conversations = _BoundConversations(self, JsonConversationStore(db))
        self.model = _Model(self)
        self.middleware = Middleware(
            before_model=self._before_model,
            after_model=self._after_model,
            before_tool=self._before_tool,
            after_tool=self._after_tool,
        )

    def wake(self) -> None:
        """Open a paused process's latch: the paused call and every later one continue."""
        self._latch.set()

    def end(self) -> None:
        """End the test's use of the process: every call stuck at a boundary is cancelled.

        A killed process never resumes; this only lets the test's event loop close cleanly.
        """
        for stuck in self._stuck:
            stuck.cancel()

    async def _cross(self, boundary: Boundary) -> None:
        self.boundaries.append(boundary)
        if self._stop is None or len(self.boundaries) < self._stop.at:
            return
        if len(self.boundaries) == self._stop.at:
            self.halted.set()
        stuck = asyncio.get_running_loop().create_future()
        self._stuck.append(stuck)
        if self._stop.kind == "pause":
            latch = asyncio.ensure_future(self._latch.wait())
            latch.add_done_callback(lambda _: stuck.done() or stuck.set_result(None))
            stuck.add_done_callback(lambda _: latch.cancel())
        await stuck

    async def around(self, command: CommandKind, port: str, call: Callable[[], Awaitable[T]]) -> T:
        """Cross the boundary before the call, make it, then cross the one after it."""
        await self._cross(Boundary(side="before", command=command, port=port))
        value = await call()
        await self._cross(Boundary(side="after", command=command, port=port))
        return value

    async def _hook(self, name: str) -> Decision:
        async def proceed() -> Decision:
            return Proceed()

        return await self.around("consult", name, proceed)

    async def _before_model(self, ctx: StepContext) -> Decision:
        return await self._hook("beforeModel")

    async def _after_model(self, ctx: StepContext, message: AssistantMessage) -> Decision:
        return await self._hook("afterModel")

    async def _before_tool(self, ctx: StepContext, call: ToolCall) -> Decision:
        return await self._hook("beforeTool")

    async def _after_tool(self, ctx: StepContext, call: ToolCall, result: ToolResult) -> Decision:
        return await self._hook("afterTool")

    def tools(self, publish_needs_approval: bool) -> list[Tool[Never]]:
        """Return the scenario's tools: search, publish and notify, each behind its boundaries."""
        world = self.world

        async def search(_input: JsonValue, _ctx: ToolContext) -> JsonValue:
            async def run() -> JsonValue:
                return "three reviews"

            return await self.around("run-tools", "execute:search", run)

        async def publish(_input: JsonValue, ctx: ToolContext) -> JsonValue:
            async def run() -> JsonValue:
                world.published.append(ctx.idempotency_key)
                return "published"

            return await self.around("run-tools", "execute:publish", run)

        async def notify(_input: JsonValue, ctx: ToolContext) -> JsonValue:
            async def run() -> JsonValue:
                world.sent.append(ctx.idempotency_key)
                world.effects.add(ctx.idempotency_key)
                return "notified"

            return await self.around("run-tools", "execute:notify", run)

        made: list[Tool[JsonValue]] = [
            Tool(
                name="search",
                description="Searches the reviews.",
                input_schema={"type": "object"},
                effect="read",
                execute=search,
            ),
            Tool(
                name="publish",
                description="Publishes a review.",
                input_schema={"type": "object"},
                effect="write",
                needs_approval=publish_needs_approval,
                execute=publish,
            ),
            Tool(
                name="notify",
                description="Notifies the subscribers.",
                input_schema={"type": "object"},
                effect="external",
                idempotent=True,
                execute=notify,
            ),
        ]
        tools: list[Tool[Never]] = [*made]
        return tools

    def durable(self, port: SavePort) -> SavePort:
        """Wrap a save port, so that each save has its two boundaries."""
        return _BoundSaves(self, port)


class _Model:
    def __init__(self, process: Process) -> None:
        self._process = process

    @property
    def id(self) -> str:
        return "test:publisher"

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        del signal
        world = self._process.world

        async def call() -> list[ModelStreamPart]:
            world.requests.append(request)
            return _reply_to(request)

        for part in await self._process.around("call-model", "model", call):
            yield part


class _BoundSaves:
    def __init__(self, process: Process, port: SavePort) -> None:
        self._process = process
        self._port = port

    @property
    def journal(self) -> Sequence[JournalEntry]:
        return self._port.journal

    async def save(self, save: Save) -> Literal["ok", "lost"]:
        return await self._process.around(
            "save", f"save:{save.point}", lambda: self._port.save(save)
        )


class _BoundRuns:
    def __init__(self, process: Process, runs: JsonRunStore) -> None:
        self._around = process.around
        self._runs = runs

    async def create(self, record: RunRecord) -> Literal["ok", "conflict"]:
        return await self._around("store", "runs.create", lambda: self._runs.create(record))

    async def load(self, run_id: str) -> RunRecord | None:
        return await self._around("store", "runs.load", lambda: self._runs.load(run_id))

    async def acquire(
        self, run_id: str, version: int, lease: Lease, now: int
    ) -> tuple[Literal["ok", "conflict"], RunRecord] | None:
        return await self._around(
            "store", "runs.acquire", lambda: self._runs.acquire(run_id, version, lease, now)
        )

    async def write(
        self, run_id: str, owner: str, version: int, update: RunWrite
    ) -> Literal["ok", "lost"]:
        return await self._around(
            "store", "runs.write", lambda: self._runs.write(run_id, owner, version, update)
        )


class _BoundApprovals:
    def __init__(self, process: Process, approvals: JsonApprovalStore) -> None:
        self._around = process.around
        self._approvals = approvals

    async def save_run(self, run_id: str, state: SerializedRunState) -> None:
        await self._around(
            "store", "approvals.saveRun", lambda: self._approvals.save_run(run_id, state)
        )

    async def load_run(self, run_id: str) -> StoredRun | None:
        return await self._around(
            "store", "approvals.loadRun", lambda: self._approvals.load_run(run_id)
        )

    async def claim_run(self, run_id: str, version: int) -> RunClaim | None:
        return await self._around(
            "store", "approvals.claimRun", lambda: self._approvals.claim_run(run_id, version)
        )

    async def put(self, record: ApprovalRecord) -> ApprovalWrite:
        return await self._around("store", "approvals.put", lambda: self._approvals.put(record))

    async def get(self, request_id: str) -> ApprovalRecord | None:
        return await self._around("store", "approvals.get", lambda: self._approvals.get(request_id))

    async def answer(
        self, request_id: str, version: int, update: ApprovalUpdate
    ) -> ApprovalWrite | None:
        return await self._around(
            "store",
            "approvals.answer",
            lambda: self._approvals.answer(request_id, version, update),
        )

    async def pending_for(self, assignee: str | None = None) -> Sequence[ApprovalRecord]:
        return await self._around(
            "store", "approvals.pendingFor", lambda: self._approvals.pending_for(assignee)
        )

    async def for_run(self, run_id: str) -> Sequence[ApprovalRecord]:
        return await self._around(
            "store", "approvals.forRun", lambda: self._approvals.for_run(run_id)
        )


class _BoundConversations:
    def __init__(self, process: Process, conversations: JsonConversationStore) -> None:
        self._around = process.around
        self._conversations = conversations

    async def load(self, conversation_id: str, last: int) -> Sequence[ConversationExchange]:
        return await self._around(
            "load-conversation",
            "conversations.load",
            lambda: self._conversations.load(conversation_id, last),
        )

    async def append(self, conversation_id: str, exchange: ConversationExchange) -> None:
        await self._around(
            "append-conversation",
            "conversations.append",
            lambda: self._conversations.append(conversation_id, exchange),
        )


def scenario_agent(
    process: Process, *, clock: Clock, ids: IdGen, publish_needs_approval: bool = False
) -> Agent:
    """Return the scenario's agent in a process: `max_steps` 3, the proceeding middleware."""
    return define_agent(
        name=AGENT,
        model=process.model,
        tools=process.tools(publish_needs_approval),
        middleware=[process.middleware],
        budget=Budget(max_steps=3),
        clock=clock,
        ids=ids,
    )


@dataclass(frozen=True, slots=True, kw_only=True)
class Consumed:
    """A run consumed in the background: `events` fills as events come; `done` ends with it."""

    events: list[AgentEvent]
    done: asyncio.Task[list[AgentEvent]]


def consume(events: AsyncIterable[AgentEvent]) -> Consumed:
    """Consume a run in a background task; it never ends for a killed process."""
    seen: list[AgentEvent] = []

    async def drain() -> list[AgentEvent]:
        async for event in events:
            seen.append(event)
        return seen

    return Consumed(events=seen, done=asyncio.create_task(drain()))


async def first_of(done: Awaitable[object], process: Process) -> bool:
    """Wait for `done` or for the process to halt; True when it halted first."""
    finished = asyncio.ensure_future(done)
    halted = asyncio.create_task(process.halted.wait())
    await asyncio.wait({finished, halted}, return_when=asyncio.FIRST_COMPLETED)
    halted.cancel()
    return not finished.done()


async def until_end_or_halt(run: Consumed, process: Process) -> bool:
    """Wait for a run to end or its process to halt; True when it halted first."""
    return await first_of(run.done, process)


def summed_usage(executions: Sequence[Sequence[AgentEvent]]) -> Usage:
    """Return the sum of the `usage` events of every execution, `estimated` when any was."""
    input_tokens = output_tokens = 0
    estimated = False
    for events in executions:
        for event in events:
            if isinstance(event, UsageReported):
                input_tokens += event.usage.input_tokens
                output_tokens += event.usage.output_tokens
                estimated = estimated or event.usage.estimated
    return Usage(input_tokens=input_tokens, output_tokens=output_tokens, estimated=estimated)


def outcome_of(events: Sequence[AgentEvent]) -> RunEnd | None:
    """Return the outcome an execution's terminal event gives: its stop and output, or its error."""
    last = events[-1] if events else None
    if isinstance(last, RunFinished):
        return StopEnd(stop_reason=last.stop_reason, output=last.output)
    if isinstance(last, RunFailed):
        return ErrorEnd(error=last.error)
    return None

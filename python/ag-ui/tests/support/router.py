# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Scripted agents behind the router, and its raw requests.

The reference's `packages/elysia/test/support/runs.ts` and `client.ts`: per-run scripted models
handed out by `start`, approval tools that record what they ran, a clock the test moves (starting
at 2200-01-01), latches, and the router's hooks as mutable policies a test changes between
requests. The reference's official client has no Python counterpart: `frames_of` checks each
stream as `client_run` does.
"""

import asyncio
import inspect
import json
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from typing import Never

from lugos.ag_ui import (
    AguiActivity,
    AguiApprovals,
    AguiAssignContext,
    AguiRefusal,
    AguiStart,
    AguiStartContext,
    Serve,
    agui_router,
)
from lugos.core import (
    AbortController,
    AbortSignal,
    AgentEvent,
    ApprovalAnswer,
    ApprovalRecord,
    ApprovalStore,
    Budget,
    Elicitation,
    FinishPart,
    FinishReason,
    HttpRequest,
    HttpResponse,
    Interrupted,
    JsonValue,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    ReportedUsage,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolMessage,
    approval_record_from_json,
    approval_record_to_json,
    define_agent,
)
from lugos.hitl import (
    ApprovalDesk,
    MemoryApprovalStore,
    RecordOptions,
    ask_tool,
    create_approvals,
    memory_approval_store,
)
from lugos.testing import FakeModel, fake_model, fixed_clock, sequential_ids

from .client import Frame, parse_frames, read_text, verify

FUTURE = 7_258_118_400_000
"""2200-01-01T00:00:00Z: the server's clock wherever a client drives an interrupt."""
DAY = 86_400_000
ORIGIN = "http://lugos.test"
USAGE = ReportedUsage(input_tokens=4, output_tokens=2)


@dataclass(frozen=True, slots=True)
class Ctx:
    """The caller's context: a marker that tools record."""

    marker: str


def marker_of(ctx: ToolContext) -> str:
    """Return the marker of a tool call's context, or '' when it has none."""
    return ctx.context.marker if isinstance(ctx.context, Ctx) else ""


def text_turn(*deltas: str) -> list[ModelStreamPart]:
    """Return a final text reply streamed in `deltas`."""
    parts: list[ModelStreamPart] = [TextDeltaPart(delta=delta) for delta in deltas]
    parts.append(FinishPart(finish_reason=FinishReason(unified="stop"), usage=USAGE))
    return parts


def call_turn(*calls: tuple[str, JsonValue]) -> list[ModelStreamPart]:
    """Return a reply that makes each tool call `(name, input)`, with the call id `call-<name>`."""
    parts: list[ModelStreamPart] = [
        ToolCall(call_id=f"call-{name}", name=name, input=json.dumps(value, separators=(",", ":")))
        for name, value in calls
    ]
    parts.append(FinishPart(finish_reason=FinishReason(unified="tool-calls"), usage=USAGE))
    return parts


def tool_turn(names: Sequence[str], value: JsonValue = None) -> list[ModelStreamPart]:
    """Return a reply that calls each named tool with `value` (`{"text": "draft"}` by default)."""
    given: JsonValue = {"text": "draft"} if value is None else value
    return call_turn(*((name, given) for name in names))


FORM: dict[str, JsonValue] = {
    "type": "object",
    "properties": {
        "title": {"type": "string", "minLength": 1},
        "copies": {"type": "integer", "minimum": 1},
        "format": {"type": "string", "enum": ["paper", "ebook"]},
    },
    "required": ["title", "copies"],
}
"""An MCP form with a required string, a required integer and an optional single-select."""
ASK: dict[str, JsonValue] = {"message": "Which book, and how many copies?", "requestedSchema": FORM}
"""The input of an `ask` call with `FORM`."""
CONTENT: dict[str, JsonValue] = {"title": "Dune", "copies": 2, "format": "paper"}
"""Content that `FORM` accepts."""


class MovableClock:
    """A clock double that reads the time the test sets."""

    def __init__(self, start: int) -> None:
        """Start at `start`."""
        self.time = start

    def now(self) -> int:
        """Return the time the test set."""
        return self.time

    def set(self, time: int) -> None:
        """Move the clock to `time`."""
        self.time = time


class Latch:
    """A gate the test opens."""

    def __init__(self) -> None:
        """Make a closed latch."""
        self._event = asyncio.Event()

    def open(self) -> None:
        """Open the latch."""
        self._event.set()

    async def wait(self) -> None:
        """Wait until the latch is open."""
        await self._event.wait()


@dataclass(frozen=True, slots=True, kw_only=True)
class Ran:
    """What an approval tool saw on one run."""

    name: str
    input: JsonValue
    marker: str
    aborted: bool


@dataclass(slots=True)
class Log:
    """Each tool start, and each completion with what it saw."""

    started: list[str] = field(default_factory=lambda: [])
    ran: list[Ran] = field(default_factory=lambda: [])


def approval_tool(name: str, log: Log, wait: Latch | None = None) -> Tool[Never]:
    """Return a `write` tool that needs approval.

    It records each start in `log.started` and each completion in `log.ran`, after waiting for
    `wait` when given, and returns `<name> done`.
    """

    async def execute(value: JsonValue, ctx: ToolContext) -> JsonValue:
        log.started.append(name)
        if wait is not None:
            await wait.wait()
        log.ran.append(
            Ran(name=name, input=value, marker=marker_of(ctx), aborted=ctx.signal.aborted)
        )
        return f"{name} done"

    made: Tool[JsonValue] = Tool(
        name=name,
        description=f"Runs {name}.",
        input_schema={"type": "object"},
        effect="write",
        needs_approval=True,
        execute=execute,
    )
    return made


def ask_tools(log: Log) -> list[Tool[Never]]:
    """Return `lugos-hitl`'s `ask`, logged in `log`, and an `answer` end tool giving its input."""
    ask = ask_tool()

    def execute(value: Elicitation, ctx: ToolContext) -> object:
        log.started.append(ask.name)
        asked: JsonValue = {"message": value.message, "requestedSchema": value.requested_schema}
        log.ran.append(Ran(name=ask.name, input=asked, marker="", aborted=ctx.signal.aborted))
        return ask.execute(value, ctx)

    answer: Tool[JsonValue] = Tool(
        name="answer",
        description="Gives the answer.",
        input_schema={"type": "object"},
        effect="read",
        execute=lambda value, _ctx: value,
    )
    return [replace(ask, execute=execute), answer]


class HangingModel:
    """A model that streams `delta`, then waits until its model call is aborted, and raises."""

    def __init__(self, delta: str = "Thinking") -> None:
        """Stream `delta` first."""
        self.signals: list[AbortSignal] = []
        self.waiting = asyncio.Event()
        self._delta = delta

    @property
    def id(self) -> str:
        """The model's id."""
        return "fake:model"

    def stream(self, request: ModelRequest, signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
        """Stream the delta, then wait for the signal."""
        self.signals.append(signal)
        return self._stream(signal)

    async def _stream(self, signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
        yield TextDeltaPart(delta=self._delta)
        self.waiting.set()
        await signal.wait()
        signal.throw_if_aborted()


def tool_results_seen(model: FakeModel) -> dict[str, tuple[str, JsonValue]]:
    """Return the tool results the model received, by call id: kind and output."""
    seen: dict[str, tuple[str, JsonValue]] = {}
    for request in model.requests:
        for message in request.messages:
            if isinstance(message, ToolMessage):
                for part in message.content:
                    seen[part.call_id] = (part.kind, part.output)
    return seen


def new_run_body(run_id: str, thread_id: str = "t1") -> dict[str, JsonValue]:
    """Return a new-run `RunAgentInput` with one user message."""
    return {
        "threadId": thread_id,
        "runId": run_id,
        "state": {},
        "messages": [{"id": "user-1", "role": "user", "content": "Hello"}],
        "tools": [],
        "context": [],
        "forwardedProps": {},
    }


def resume_body(
    run_id: str, entries: Sequence[JsonValue], thread_id: str = "t1"
) -> dict[str, JsonValue]:
    """Return a resume `RunAgentInput`, as an editor answering through a raw request sends it."""
    return {
        "threadId": thread_id,
        "runId": run_id,
        "messages": [],
        "tools": [],
        "context": [],
        "resume": list(entries),
    }


def resolved(interrupt_id: str, payload: JsonValue = None) -> JsonValue:
    """Return a `resolved` resume entry with `payload` (`{"answer": "approved"}` by default)."""
    given: JsonValue = {"answer": "approved"} if payload is None else payload
    return {"interruptId": interrupt_id, "status": "resolved", "payload": given}


def raw_request(path: str, body: JsonValue, actor: str | None = None) -> HttpRequest:
    """Return a raw POST to `path` with a JSON body, sent as `actor` when given."""
    headers = {"content-type": "application/json", "accept": "text/event-stream"}
    if actor is not None:
        headers["x-actor"] = actor
    text = json.dumps(body, separators=(",", ":"))
    return HttpRequest(url=ORIGIN + path, method="POST", headers=headers, body=text.encode())


def get_request(path: str, actor: str | None = None) -> HttpRequest:
    """Return a GET of `path`, sent as `actor` when given."""
    headers = {} if actor is None else {"x-actor": actor}
    return HttpRequest(url=ORIGIN + path, method="GET", headers=headers)


def header_actor(request: HttpRequest) -> str | HttpResponse:
    """Return the `x-actor` header, or a 401 with no body."""
    actor = request.headers.get("x-actor")
    return actor if actor is not None else response_of(401, "")


def response_of(status: int, text: str, content_type: str | None = None) -> HttpResponse:
    """Return a response whose body is `text`."""

    async def body() -> AsyncIterator[bytes]:
        if text:
            yield text.encode()

    headers = {} if content_type is None else {"content-type": content_type}
    return HttpResponse(status=status, headers=headers, body=body())


@dataclass(frozen=True, slots=True, kw_only=True)
class Streamed:
    """A response read to its end, with its frames; a refusal has none."""

    response: HttpResponse
    text: str
    frames: list[Frame]

    @property
    def finished(self) -> Frame | None:
        """The `RUN_FINISHED` frame, if any."""
        return next((f for f in self.frames if f["type"] == "RUN_FINISHED"), None)

    @property
    def interrupts(self) -> list[str]:
        """The ids of the interrupts the `RUN_FINISHED` lists."""
        outcome = (self.finished or {}).get("outcome")
        if not isinstance(outcome, dict) or outcome.get("type") != "interrupt":
            return []
        listed = outcome.get("interrupts")
        return (
            [str(each["id"]) for each in listed if isinstance(each, dict)]
            if isinstance(listed, list)
            else []
        )

    @property
    def lugos_run_id(self) -> JsonValue:
        """The lugos run id that `RUN_STARTED` carries in `metadata.lugos.runId`."""
        empty: Frame = {}
        started = next((f for f in self.frames if f["type"] == "RUN_STARTED"), empty)
        metadata = started.get("metadata")
        lugos = metadata.get("lugos") if isinstance(metadata, dict) else None
        return lugos.get("runId") if isinstance(lugos, dict) else None


async def frames_of(response: HttpResponse) -> Streamed:
    """Read a response; a stream's frames are checked as a client checks them."""
    text = await read_text(response)
    frames = parse_frames(text) if 200 <= response.status < 300 else []
    verify(frames)
    return Streamed(response=response, text=text, frames=frames)


@dataclass(slots=True)
class Policy:
    """The router's hooks as the test sets them between requests."""

    actor: Callable[[HttpRequest], object] = header_actor
    can_answer: Callable[[str, ApprovalRecord, ApprovalAnswer], object] = (
        lambda actor, _record, _answer: actor == "editor"
    )
    assign: Callable[[Sequence[Interrupted], AguiAssignContext], object] = lambda _events, _ctx: (
        RecordOptions(assignees=["editor"], ttl_ms=DAY)
    )
    refuse_resume: HttpResponse | None = None


async def _settled(value: object) -> object:
    if inspect.isawaitable(value):
        result: object = await value
        return result
    return value


class Harness:
    """An app serving the agent `writer` through the router.

    A memory approval store and a movable clock at 2200-01-01. Each run takes the next model
    queued with `next`; the agent's own model has no script, so a run without a queued model
    fails. The actor is the `x-actor` header, else 401; `policy` holds the mutable hooks.
    """

    def __init__(
        self,
        *,
        tools: Sequence[str] = ("publish",),
        wait: Latch | None = None,
        approvals: bool = True,
        wrap: Callable[[MemoryApprovalStore], ApprovalStore] | None = None,
        wrap_desk: Callable[[ApprovalDesk], ApprovalDesk] | None = None,
        activities: Callable[[AgentEvent], AguiActivity | None] | None = None,
        prefix: str = "",
        rival: bool = False,
        ask: bool = False,
        extra: Sequence[Tool[Never]] = (),
        on_refusal: Callable[[AguiRefusal], Awaitable[None]] | None = None,
    ) -> None:
        """Build the app as the reference's `harness` does."""
        self.clock = MovableClock(FUTURE)
        self.store = memory_approval_store()
        store: ApprovalStore = wrap(self.store) if wrap else self.store
        self.desk = create_approvals(store=store, clock=self.clock)
        self.log = Log()
        self.rival_log = Log()
        self.queue: list[ModelPort] = []
        self.starts: list[bool] = []
        self.policy = Policy()
        self.prefix = prefix
        writer_tools = [
            *(approval_tool(name, self.log, wait) for name in tools),
            *(ask_tools(self.log) if ask else []),
            *extra,
        ]
        writer = define_agent(
            name="writer",
            model=fake_model([]),
            tools=writer_tools,
            budget=Budget(max_steps=6),
            clock=fixed_clock(0),
            ids=sequential_ids("lugos-"),
            end_on="answer" if ask else None,
        )
        agents = {"writer": writer}
        if rival:
            agents["rival"] = define_agent(
                name="rival",
                model=fake_model([]),
                tools=[approval_tool(name, self.rival_log) for name in tools],
                budget=Budget(max_steps=6),
                clock=fixed_clock(0),
                ids=sequential_ids("rival-"),
            )
        policy = self.policy

        async def actor(request: HttpRequest) -> str | HttpResponse:
            value = await _settled(policy.actor(request))
            assert isinstance(value, (str, HttpResponse))
            return value

        async def can_answer(actor: str, record: ApprovalRecord, answer: ApprovalAnswer) -> object:
            return await _settled(policy.can_answer(actor, record, answer))

        async def assign(events: Sequence[Interrupted], ctx: AguiAssignContext) -> RecordOptions:
            value = await _settled(policy.assign(events, ctx))
            assert isinstance(value, RecordOptions)
            return value

        self.hooks = AguiApprovals(
            desk=wrap_desk(self.desk) if wrap_desk else self.desk,
            actor=actor,
            can_answer=can_answer,
            assign=assign,
            on_refusal=on_refusal,
        )

        def start(ctx: AguiStartContext) -> AguiStart | HttpResponse:
            self.starts.append(ctx.resuming)
            if ctx.resuming and policy.refuse_resume is not None:
                return policy.refuse_resume
            model = self.queue.pop(0) if self.queue else None
            marker = "resumed" if ctx.resuming else "new"
            return AguiStart(input="Publish the summary.", context=Ctx(marker), model=model)

        self.app: Serve = agui_router(
            agents=agents,
            start=start,
            prefix=prefix,
            approvals=self.hooks if approvals else None,
            activities=activities,
        )

    def next(self, *turns: Sequence[ModelStreamPart]) -> FakeModel:
        """Queue a scripted model for the next run and return it."""
        model = fake_model(turns)
        self.queue.append(model)
        return model

    async def new_run(
        self, run_id: str, *, signal: AbortSignal | None = None, actor: str = "author"
    ) -> Streamed:
        """Post a raw new run as `actor`; return its frames and the interrupts it lists."""
        request = raw_request(f"{self.prefix}/agents/writer/runs", new_run_body(run_id), actor)
        return await frames_of(await self.app(request, signal or AbortController().signal))

    async def resume(
        self,
        entries: Sequence[JsonValue],
        *,
        actor: str | None = "editor",
        run_id: str = "resume-1",
        signal: AbortSignal | None = None,
        agent: str = "writer",
    ) -> HttpResponse:
        """Post a raw resume as `actor` (None for no actor) to `agent`'s route."""
        path = f"{self.prefix}/agents/{agent}/runs"
        request = raw_request(path, resume_body(run_id, entries), actor)
        return await self.app(request, signal or AbortController().signal)

    def records(self) -> list[ApprovalRecord]:
        """Every stored record, as the store holds them."""
        stored = self.store.to_json()
        assert isinstance(stored, dict) and isinstance(stored["records"], list)
        return [approval_record_from_json(record) for record in stored["records"]]

    def claimed(self) -> list[JsonValue]:
        """Return the `claimed` flag of every stored run, as the store's JSON form holds it."""
        stored = self.store.to_json()
        assert isinstance(stored, dict) and isinstance(stored["runs"], list)
        return [run["claimed"] for run in stored["runs"] if isinstance(run, dict)]


def records_json(records: Sequence[ApprovalRecord]) -> list[JsonValue]:
    """Return records in their JSON form."""
    return [approval_record_to_json(record) for record in records]


def assert_matches(actual: JsonValue | Frame, expected: JsonValue) -> None:
    """Fail unless `actual` matches `expected` as `toMatchObject` does.

    Objects match as subsets, arrays element by element with the same length, anything else by
    equality.
    """
    if isinstance(expected, dict):
        if not isinstance(actual, Mapping):
            raise AssertionError(f"{actual!r} is not an object like {expected!r}")
        for key, value in expected.items():
            if key not in actual:
                raise AssertionError(f"{key!r} is missing from {actual!r}")
            assert_matches(actual[key], value)
    elif isinstance(expected, list):
        if not isinstance(actual, list) or len(actual) != len(expected):
            raise AssertionError(f"{actual!r} does not match {expected!r}")
        for item, wanted in zip(actual, expected, strict=True):
            assert_matches(item, wanted)
    elif actual != expected:
        raise AssertionError(f"{actual!r} != {expected!r}")


async def first_of(*awaitables: Awaitable[object]) -> None:
    """Wait until the first of `awaitables` completes, as `Promise.race` does.

    The others keep running; the test case's loop cancels them when it closes.
    """
    tasks = [asyncio.ensure_future(awaitable) for awaitable in awaitables]
    await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)

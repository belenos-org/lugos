# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/acceptance/returned-ask.test.ts
"""A returned ask (ADR 0010, section 4).

A tool asks the user by returning a `ToolElicitation`; the resume calls it again with the answer
and its carry, and the attempt rule covers each round.
"""

import asyncio
import json
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field, replace

from lugos.core import (
    UNSET,
    Absent,
    Agent,
    AgentEvent,
    ApprovalRequest,
    Approvals,
    Approved,
    Budget,
    Denied,
    Elicitation,
    Interrupted,
    JournalEntry,
    JsonValue,
    Middleware,
    ModelRequest,
    ModelStreamPart,
    OutcomeUnknown,
    Proceed,
    Returned,
    RunFinished,
    Save,
    SaveEntry,
    SaveState,
    SerializedRunState,
    StepContext,
    Tool,
    ToolCall,
    ToolContext,
    ToolElicitation,
    ToolMessage,
    ToolResult,
    ToolResultReported,
    define_agent,
    message_to_json,
    run_state_from_json,
    run_state_to_json,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.save_port import SaveAnswer, SavePortDouble
from ..support.scripted_model import (
    FixedClock,
    ScriptedModel,
    SequentialIds,
    collect,
    text_turn,
    tool_turn,
)

Turns = Sequence[Sequence[ModelStreamPart]]


@dataclass(frozen=True)
class Execution:
    """What one execution of a tool saw."""

    name: str
    call_id: str
    idempotency_key: str
    answer: JsonValue | Absent
    carry: JsonValue | Absent


DATE_FORM = Elicitation(
    message="Which date?",
    requested_schema={"type": "object", "properties": {"date": {"type": "string"}}},
)
OK_FORM = Elicitation(
    message="Confirm?",
    requested_schema={"type": "object", "properties": {"ok": {"type": "boolean"}}},
)
CARRY: JsonValue = {"requestState": "opaque-1", "round": 1}
ECHOED = ToolResult(
    call_id="c3",
    name="echo",
    kind="value",
    output={
        "elicitation": {
            "message": "Which date?",
            "requestedSchema": {"type": "object", "properties": {"date": {"type": "string"}}},
        },
        "carry": CARRY,
    },
)
"""The plain object `echo` returns: a value result, not an ask."""


def interrupts_of(events: Sequence[AgentEvent]) -> list[Interrupted]:
    """Return the interrupt events of a run."""
    return [event for event in events if isinstance(event, Interrupted)]


def results_of(events: Sequence[AgentEvent]) -> list[ToolResult]:
    """Return the tool results of a run."""
    return [event.result for event in events if isinstance(event, ToolResultReported)]


def tool_message_of(request: ModelRequest) -> str:
    """Return the JSON text of a request's tool messages."""
    return json.dumps(
        [message_to_json(m) for m in request.messages if isinstance(m, ToolMessage)],
        separators=(",", ":"),
    )


def text_of(value: JsonValue) -> str:
    """Return a value as compact JSON text, as the reference's `JSON.stringify`."""
    return json.dumps(value, separators=(",", ":"))


def field_of(value: JsonValue | Absent, key: str) -> JsonValue | Absent:
    """Return a field of a JSON object, or UNSET."""
    return value.get(key, UNSET) if isinstance(value, dict) else UNSET


def round_trip(state: SerializedRunState) -> SerializedRunState:
    """Return a state through a JSON round trip."""
    return run_state_from_json(json.loads(json.dumps(run_state_to_json(state))))


@dataclass
class Asker:
    """The asker agent, the tools afterTool was consulted for, and the executions."""

    agent: Agent
    model: ScriptedModel
    consulted: list[str] = field(default_factory=list[str])


def asker(turns: Turns, executions: list[Execution]) -> Asker:
    """`book` asks with a carry, then returns V; `confirm` asks without one; `echo` returns a
    plain object with an ask's keys. `afterTool` logs the tool calls it is consulted for.
    """
    consulted: list[str] = []

    def tool(name: str, run: Callable[[ToolContext], object]) -> Tool[object]:
        def execute(_input: object, ctx: ToolContext) -> object:
            executions.append(
                Execution(name, ctx.call_id, ctx.idempotency_key, ctx.answer, ctx.carry)
            )
            return run(ctx)

        return Tool(
            name=name,
            description=f"The {name} tool.",
            input_schema={"type": "object"},
            effect="external" if name == "book" else "read",
            execute=execute,
        )

    def after(_ctx: StepContext, call: ToolCall, _result: ToolResult) -> Proceed:
        consulted.append(call.name)
        return Proceed()

    def book(ctx: ToolContext) -> object:
        if ctx.answer is UNSET:
            return ToolElicitation(elicitation=DATE_FORM, carry=CARRY)
        return {"booked": ctx.answer, "carry": None if ctx.carry is UNSET else ctx.carry}

    def confirm(ctx: ToolContext) -> object:
        if ctx.answer is UNSET:
            return ToolElicitation(elicitation=OK_FORM)
        return {"confirmed": ctx.answer}

    def echo(_ctx: ToolContext) -> object:
        return {
            "elicitation": {
                "message": "Which date?",
                "requestedSchema": {
                    "type": "object",
                    "properties": {"date": {"type": "string"}},
                },
            },
            "carry": CARRY,
        }

    model = ScriptedModel(turns)
    agent = define_agent(
        name="asker",
        model=model,
        tools=[tool("book", book), tool("confirm", confirm), tool("echo", echo)],
        middleware=[Middleware(after_tool=after)],
        budget=Budget(max_steps=3),
        clock=FixedClock(),
        ids=SequentialIds(),
    )
    return Asker(agent, model, consulted)


ASK_TURN = tool_turn([("c1", "book", "{}"), ("c2", "confirm", "{}"), ("c3", "echo", "{}")])


@dataclass
class Asked:
    """The run of FR-MI1, interrupted by the two asks; its state after a JSON round trip."""

    first: Asker
    events: list[AgentEvent]
    state: SerializedRunState
    executions: list[Execution]
    book: str
    confirm: str


async def asked() -> Asked:
    """Run FR-MI1's first run."""
    executions: list[Execution] = []
    first = asker([ASK_TURN], executions)
    events = await collect(first.agent.run("Book it."))
    interrupt = interrupts_of(events)[0]
    state = round_trip(interrupt.state)

    def id_of(name: str) -> str:
        return next(
            request.request_id
            for request in state.approvals
            if request.call is not None and request.call.name == name
        )

    return Asked(first, events, state, executions, id_of("book"), id_of("confirm"))


def publisher(turns: Turns, executions: list[Execution], log: list[str] | None = None) -> Agent:
    """Return an agent whose `publish` (write) tool asks twice, keeping the first answer."""

    def execute(_input: object, ctx: ToolContext) -> object:
        executions.append(
            Execution("publish", ctx.call_id, ctx.idempotency_key, ctx.answer, ctx.carry)
        )
        if log is not None:
            log.append("execute")
        round = field_of(ctx.carry, "round")
        answer: JsonValue = None if ctx.answer is UNSET else ctx.answer
        if round is UNSET:
            return ToolElicitation(elicitation=DATE_FORM, carry={"round": 1})
        if round == 1:
            return ToolElicitation(elicitation=OK_FORM, carry={"round": 2, "first": answer})
        first = field_of(ctx.carry, "first")
        return {"date": None if first is UNSET else first, "ok": answer}

    publish = Tool[object](
        name="publish",
        description="Publishes.",
        input_schema={"type": "object"},
        effect="write",
        execute=execute,
    )
    return define_agent(
        name="publisher",
        model=ScriptedModel(turns),
        tools=[publish],
        budget=Budget(max_steps=3),
        clock=FixedClock(),
        ids=SequentialIds(),
    )


PUBLISH_TURN = tool_turn([("c1", "publish", "{}")])
DATE: JsonValue = {"date": "2026-12-24"}
OK: JsonValue = {"ok": True}


@dataclass
class RoundOne:
    """A durable run of `publisher` that asks round 1: its interrupt state and request id."""

    port: SavePortDouble
    events: list[AgentEvent]
    state: SerializedRunState
    request_id: str
    key: str


async def round_one(executions: list[Execution], log: list[str] | None = None) -> RoundOne:
    """Run `publisher` durably up to its first ask."""
    port = SavePortDouble(log=log)
    events = await port.collect(
        publisher([PUBLISH_TURN], executions, log).run("Publish.", durable=port)
    )
    ask = interrupts_of(events)[0]
    state = round_trip(ask.state)
    return RoundOne(port, events, state, ask.request.request_id, f"{state.run_id}:1:0")


def first_save(port: SavePortDouble, point: str) -> Save | None:
    """Return the first save at `point`."""
    return next((each.save for each in port.saves if each.save.point == point), None)


class ReturnedAskTest(OfflineAsyncTestCase):
    """A returned ask."""

    async def test_ask_and_resume(self) -> None:
        """FR-MI1: given a tool whose execute returns toolElicitation(e, carry) the first time
        and a value V built from ctx.answer and ctx.carry the second, a tool that asks with
        toolElicitation(e) and no carry, and a plain object with the same keys returned by another
        tool, when the run calls each, then is resumed approved with content after a JSON round
        trip of the interrupt state, then the first run ends interrupted with one request holding
        elicitation e, carry, the call and the effect, afterTool not consulted for the ask; the
        resume runs execute once more with the same callId and idempotencyKey, ctx.answer equal
        to content and ctx.carry equal to carry, and the model next request holds V; the
        carry-less ask is re-run the same way with ctx.carry undefined; the plain object is a
        value result, not an ask
        """
        run = await asked()
        self.assertEqual(run.events[-1], RunFinished(stop_reason="interrupted"))
        reasons = [request.reason for request in run.state.approvals]
        self.assertEqual(
            list(run.state.approvals),
            [
                ApprovalRequest(
                    request_id=run.book,
                    reason=reasons[0],
                    call=ToolCall(call_id="c1", name="book", input="{}"),
                    effect="external",
                    elicitation=DATE_FORM,
                    carry=CARRY,
                ),
                ApprovalRequest(
                    request_id=run.confirm,
                    reason=reasons[1],
                    call=ToolCall(call_id="c2", name="confirm", input="{}"),
                    effect="read",
                    elicitation=OK_FORM,
                ),
            ],
        )
        self.assertEqual(run.first.consulted, ["echo"])
        booked, confirmed = run.executions[:2]
        self.assertEqual([each.name for each in run.executions], ["book", "confirm", "echo"])

        content: JsonValue = {"date": "2026-12-24"}
        approvals: Approvals = {
            run.book: Approved(content=content),
            run.confirm: Approved(content=OK),
        }
        again: list[Execution] = []
        resumed = asker([text_turn(["Booked."])], again)
        done = await collect(resumed.agent.run(resume=run.state, approvals=approvals))
        last = done[-1]
        self.assertIsInstance(last, RunFinished)
        assert isinstance(last, RunFinished)
        self.assertEqual(last.stop_reason, "end")
        self.assertEqual(
            again,
            [replace(booked, answer=content, carry=CARRY), replace(confirmed, answer=OK)],
        )
        sent = tool_message_of(resumed.model.requests[0])
        self.assertIn(text_of({"booked": content, "carry": CARRY}), sent)
        self.assertIn(text_of({"confirmed": OK}), sent)
        self.assertEqual(results_of(done)[2], ECHOED)

    async def test_ask_denied(self) -> None:
        """FR-MI2: given the interrupt of FR-MI1, when it is resumed denied with a reason and
        action decline, then execute is not called again, the model receives a denied result with
        the reason and the run continues
        """
        run = await asked()
        reason = "Not this week."
        approvals: Approvals = {
            run.book: Denied(reason=reason, action="decline"),
            run.confirm: Denied(reason=reason, action="decline"),
        }
        again: list[Execution] = []
        resumed = asker([text_turn(["Not booked."])], again)
        done = await collect(resumed.agent.run(resume=run.state, approvals=approvals))
        self.assertEqual(again, [])
        sent = tool_message_of(resumed.model.requests[0])
        self.assertIn(text_of({"code": "denied", "message": reason}), sent)
        denied: JsonValue = {"code": "denied", "message": reason}
        self.assertEqual(
            results_of(done),
            [
                ToolResult(call_id="c1", name="book", kind="denied", output=denied),
                ToolResult(call_id="c2", name="confirm", kind="denied", output=denied),
                ECHOED,
            ],
        )
        self.assertEqual(done[-1], RunFinished(stop_reason="end", output="Not booked."))

    async def test_durable_rounds(self) -> None:
        """FR-MI3: given a durable run whose write tool asks through toolElicitation (round 1),
        then again (round 2), then returns V, when it runs, is resumed approved, then resumed
        approved again, then each execution is preceded by a begin save for the same key; the
        first carries no attempt, the second the round-1 requestId, the third the round-2
        requestId; no ask produces a settle save; no unknown-outcome request is raised; the last
        execution's settle holds V
        """
        executions: list[Execution] = []
        log_one: list[str] = []
        log_two: list[str] = []
        log_three: list[str] = []
        one = await round_one(executions, log_one)

        two_port = SavePortDouble(log=log_two, journal=[JournalEntry(key=one.key)])
        two_events = await two_port.collect(
            publisher([], executions, log_two).run(
                resume=one.state,
                approvals={one.request_id: Approved(content=DATE)},
                durable=two_port,
            )
        )
        two_ask = interrupts_of(two_events)[0]
        two = round_trip(two_ask.state)
        two_id = two_ask.request.request_id

        three_port = SavePortDouble(
            log=log_three, journal=[JournalEntry(key=one.key, attempt=one.request_id)]
        )
        three_events = await three_port.collect(
            publisher([text_turn(["Published."])], executions, log_three).run(
                resume=two, approvals={two_id: Approved(content=OK)}, durable=three_port
            )
        )
        last = three_events[-1]
        assert isinstance(last, RunFinished)
        self.assertEqual(last.stop_reason, "end")

        self.assertEqual(len(executions), 3)
        for log in (log_one, log_two, log_three):
            self.assertEqual(log.count("execute"), 1)
            self.assertEqual(log[log.index("execute") - 1], f"save:begin:{one.key}")
        begins = [first_save(port, "begin") for port in (one.port, two_port, three_port)]
        self.assertEqual(
            begins,
            [
                SaveEntry(point="begin", entry=JournalEntry(key=one.key)),
                SaveEntry(point="begin", entry=JournalEntry(key=one.key, attempt=one.request_id)),
                SaveEntry(point="begin", entry=JournalEntry(key=one.key, attempt=two_id)),
            ],
        )
        self.assertFalse(any(entry.startswith("save:settle") for entry in log_one))
        self.assertFalse(any(entry.startswith("save:settle") for entry in log_two))
        unknown = [
            event
            for events in (one.events, two_events, three_events)
            for event in interrupts_of(events)
            if event.request.outcome_unknown is not None
        ]
        self.assertEqual(unknown, [])
        self.assertEqual(
            first_save(three_port, "settle"),
            SaveEntry(
                point="settle",
                entry=JournalEntry(
                    key=one.key,
                    attempt=two_id,
                    outcome=Returned(value={"date": DATE, "ok": OK}),
                ),
            ),
        )

    async def test_lost_process(self) -> None:
        """FR-MI4: given the durable run of FR-MI3 whose save port stops answering after the
        round-1 retry's begin (the process dies), a recovery with the journal holding that begin
        and the same answers, and a run whose save port stops answering after round 1's ask
        returned, before the interrupt save, recovered from its reply checkpoint, when the
        recoveries run and the unknown-outcome request is then answered approved, then the first
        ends interrupted with an unknown-outcome request for the same key, execute has run twice
        in total and not a third time, and approved it runs once more with ctx.answer and
        ctx.carry undefined; the second ends interrupted with an unknown-outcome request, not a
        re-run
        """
        executions: list[Execution] = []
        one = await round_one(executions)
        approvals: Approvals = {one.request_id: Approved(content=DATE)}

        begun = False
        died = asyncio.Event()

        def dying(save: Save, _index: int) -> SaveAnswer:
            nonlocal begun
            if not begun:
                begun = save.point == "begin"
                return "ok"
            died.set()
            return "never"

        dying_port = SavePortDouble(answer=dying, journal=[JournalEntry(key=one.key)])
        # The process dies: its run is abandoned, never resumed or returned.
        abandoned = asyncio.ensure_future(
            dying_port.collect(
                publisher([], executions).run(
                    resume=one.state, approvals=approvals, durable=dying_port
                )
            )
        )
        await died.wait()
        self.assertEqual(len(executions), 2)

        journal = [JournalEntry(key=one.key, attempt=one.request_id)]
        recovery_port = SavePortDouble(journal=journal)
        recovered = await recovery_port.collect(
            publisher([], executions).run(
                resume=one.state, approvals=approvals, durable=recovery_port
            )
        )
        self.assertEqual(recovered[-1], RunFinished(stop_reason="interrupted"))
        unknown = interrupts_of(recovered)[0]
        self.assertEqual(unknown.request.outcome_unknown, OutcomeUnknown(key=one.key))
        self.assertEqual(len(executions), 2)

        retry_port = SavePortDouble(journal=journal)
        await retry_port.collect(
            publisher([], executions).run(
                resume=round_trip(unknown.state),
                approvals={unknown.request.request_id: Approved()},
                durable=retry_port,
            )
        )
        self.assertEqual(len(executions), 3)
        self.assertEqual((executions[2].answer, executions[2].carry), (UNSET, UNSET))
        self.assertEqual(executions[2].idempotency_key, one.key)

        lost: list[Execution] = []
        lost_died = asyncio.Event()

        def interrupt_dies(save: Save, _index: int) -> SaveAnswer:
            if save.point != "interrupt":
                return "ok"
            lost_died.set()
            return "never"

        lost_port = SavePortDouble(answer=interrupt_dies)
        lost_run = asyncio.ensure_future(
            lost_port.collect(publisher([PUBLISH_TURN], lost).run("Publish.", durable=lost_port))
        )
        await lost_died.wait()
        self.assertEqual(len(lost), 1)
        reply = first_save(lost_port, "reply")
        assert isinstance(reply, SaveState)
        key = f"{reply.state.run_id}:1:0"
        from_reply_port = SavePortDouble(journal=[JournalEntry(key=key)])
        from_reply = await from_reply_port.collect(
            publisher([], lost).run(resume=reply.state, durable=from_reply_port)
        )
        self.assertEqual(from_reply[-1], RunFinished(stop_reason="interrupted"))
        self.assertEqual(
            [event.request.outcome_unknown for event in interrupts_of(from_reply)],
            [OutcomeUnknown(key=key)],
        )
        self.assertEqual(len(lost), 1)
        for task in (abandoned, lost_run):
            task.cancel()


class UncarriedAskTest(OfflineAsyncTestCase):
    """A returned ask that JSON cannot carry."""

    async def test_not_json(self) -> None:
        """ends the call tool_failed without an interrupt when its carry or its form is not JSON
        (Regression: M6 judge finding, c973b5c)
        """
        asks = [
            ToolElicitation(elicitation=DATE_FORM, carry={"at": float("inf")}),
            ToolElicitation(elicitation=DATE_FORM, carry={"size": float("-inf")}),
            ToolElicitation(
                elicitation=Elicitation(
                    message="Which date?", requested_schema={"when": float("nan")}
                )
            ),
        ]
        for ask in asks:
            with self.subTest(ask=ask):
                book = Tool[object](
                    name="book",
                    description="Books.",
                    input_schema={"type": "object"},
                    effect="external",
                    execute=lambda _input, _ctx, ask=ask: ask,
                )
                agent = define_agent(
                    name="asker",
                    model=ScriptedModel([tool_turn([("c1", "book", "{}")]), text_turn(["Done."])]),
                    tools=[book],
                    budget=Budget(max_steps=2),
                    clock=FixedClock(),
                    ids=SequentialIds(),
                )
                events = await collect(agent.run("Book."))
                self.assertEqual(interrupts_of(events), [])
                [result] = results_of(events)
                self.assertEqual(result.kind, "error")
                assert isinstance(result.output, dict)
                self.assertEqual(result.output["code"], "tool_failed")
                finished = events[-1]
                assert isinstance(finished, RunFinished)
                self.assertEqual(finished.stop_reason, "end")

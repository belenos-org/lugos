# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/acceptance/recovery.test.ts
"""Durable runs, the core half of recovery (ADR 0008, sections 4 and 5).

The journal around write tool calls, unknown outcomes, and recovery from each checkpoint.
"""

import asyncio
import json
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from dataclasses import dataclass

from lugos.core import (
    AbortSignal,
    Agent,
    AgentEvent,
    Approvals,
    Approved,
    Budget,
    Coded,
    Conversation,
    ConversationExchange,
    Denied,
    Effect,
    Interrupted,
    JournaledOutcome,
    JournalEntry,
    JsonValue,
    LugosConfigError,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    OutcomeUnknown,
    OutputSchema,
    Returned,
    RunFailed,
    RunFinished,
    RunStarted,
    Save,
    SaveEntry,
    SaveState,
    SerializedRunState,
    StepStarted,
    TextDelta,
    Tool,
    ToolCall,
    ToolContext,
    ToolMessage,
    ToolResultReported,
    Usage,
    UsageReported,
    define_agent,
    message_to_json,
    request_byte_length,
    run_state_from_json,
    run_state_to_json,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.conversation_store import ConversationStoreDouble, StoreCall
from ..support.save_port import SaveAnswer, SavePortDouble
from ..support.scripted_model import (
    FixedClock,
    ScriptedModel,
    SequentialIds,
    schema,
    text_turn,
    tool_turn,
)

Turns = Sequence[Sequence[ModelStreamPart]]


def logged(
    name: str,
    log: list[str],
    effect: Effect = "write",
    idempotent: bool = False,
    needs_approval: bool | Callable[[object, ToolContext], bool] = False,
    hold: Callable[[], Awaitable[None]] | None = None,
    keys: list[str] | None = None,
) -> Tool[object]:
    """Return a tool that logs `<name>` when it starts and `<name>:done` when it ends; `hold` delays
    the end.
    """

    async def execute(_input: object, ctx: ToolContext) -> str:
        log.append(name)
        if keys is not None:
            keys.append(ctx.idempotency_key)
        if hold is not None:
            await hold()
        log.append(f"{name}:done")
        return f"{name} done"

    return Tool(
        name=name,
        description=f"The {name} tool.",
        input_schema={"type": "object"},
        effect=effect,
        idempotent=idempotent,
        needs_approval=needs_approval,
        execute=execute,
    )


LOOKUP_AND_PUBLISH = tool_turn([("c1", "lookup", "{}"), ("c2", "publish", "{}")])


class LoggingModel:
    """A scripted model that logs `model` at each model call."""

    def __init__(self, turns: Turns, log: list[str]) -> None:
        """Wrap a scripted model."""
        self._inner = ScriptedModel(turns)
        self.id = self._inner.id
        self.requests = self._inner.requests
        self._log = log

    def stream(self, request: ModelRequest, signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
        """Log, then stream."""
        self._log.append("model")
        return self._inner.stream(request, signal)


@dataclass
class Publisher:
    """An agent over `lookup` (read) and `publish` (write), whose model logs `model`."""

    log: list[str]
    model: LoggingModel
    agent: Agent


def publisher(
    turns: Turns,
    publish_idempotent: bool = False,
    asked: list[str] | None = None,
    keys: list[str] | None = None,
    hold: Callable[[], Awaitable[None]] | None = None,
) -> Publisher:
    """Build the publisher."""
    log: list[str] = []
    model = LoggingModel(turns, log)

    def needs(_input: object, _ctx: ToolContext) -> bool:
        if asked is not None:
            asked.append("publish")
        return False

    agent = define_agent(
        name="publisher",
        model=model,
        tools=[
            logged("lookup", log, effect="read"),
            logged(
                "publish",
                log,
                idempotent=publish_idempotent,
                needs_approval=needs,
                keys=keys,
                hold=hold,
            ),
        ],
        budget=Budget(max_steps=4),
        clock=FixedClock(),
        ids=SequentialIds(),
    )
    return Publisher(log, model, agent)


def checkpoint(port: SavePortDouble, point: str) -> SerializedRunState:
    """Return the state of the first save at `point`."""
    save = next(each.save for each in port.saves if each.save.point == point)
    assert isinstance(save, SaveState)
    return save.state


async def reply_checkpoint() -> tuple[SerializedRunState, str]:
    """Return the reply checkpoint of an uncrashed run whose reply calls lookup and publish."""
    original = publisher([LOOKUP_AND_PUBLISH, text_turn(["Published."])])
    port = SavePortDouble()
    await port.collect(original.agent.run("Publish it.", durable=port))
    state = checkpoint(port, "reply")
    return state, f"{state.run_id}:1:1"


def tool_message_of(request: ModelRequest) -> str:
    """Return the JSON text of a request's tool messages."""
    return json.dumps(
        [message_to_json(m) for m in request.messages if isinstance(m, ToolMessage)],
        separators=(",", ":"),
    )


def interrupts_of(events: Sequence[AgentEvent]) -> list[Interrupted]:
    """Return the interrupt events of a run."""
    return [event for event in events if isinstance(event, Interrupted)]


def text_of(value: JsonValue) -> str:
    """Compact JSON text."""
    return json.dumps(value, separators=(",", ":"))


def round_trip(state: SerializedRunState) -> SerializedRunState:
    """Return a state through a JSON round trip."""
    return run_state_from_json(json.loads(json.dumps(run_state_to_json(state))))


def ended_with(events: Sequence[AgentEvent], reason: str) -> bool:
    """Whether the last event is run.finished with `reason`."""
    last = events[-1]
    return isinstance(last, RunFinished) and last.stop_reason == reason


async def ticks(count: int) -> None:
    """Let other tasks run `count` times."""
    for _ in range(count):
        await asyncio.sleep(0)


class JournalTest(OfflineAsyncTestCase):
    """Durable runs: the journal."""

    async def test_begin_and_settle(self) -> None:
        """FR-IK3: given a durable run, maxParallelTools: 2, whose reply calls publish and
        archive (both write) and lookup (read), with the save port double, when it runs, then for
        each write call: a begin save { key } precedes its execute, and a settle save with its
        outcome precedes its tool.result event; lookup gets neither; at most two executes overlap
        """
        log: list[str] = []
        running = 0
        most = 0

        async def hold() -> None:
            nonlocal running, most
            running += 1
            most = max(most, running)
            await ticks(50)
            running -= 1

        agent = define_agent(
            name="publisher",
            model=ScriptedModel(
                [
                    tool_turn(
                        [("c1", "publish", "{}"), ("c2", "archive", "{}"), ("c3", "lookup", "{}")]
                    ),
                    text_turn(["Done."]),
                ]
            ),
            tools=[
                logged("publish", log, hold=hold),
                logged("archive", log, hold=hold),
                logged("lookup", log, effect="read", hold=hold),
            ],
            max_parallel_tools=2,
            budget=Budget(max_steps=3),
            clock=FixedClock(),
            ids=SequentialIds(),
        )
        port = SavePortDouble(log=log)
        events = await port.collect(agent.run("Publish and archive.", durable=port))
        self.assertTrue(ended_with(events, "end"))

        for name, key in (("publish", "id-1:1:0"), ("archive", "id-1:1:1")):
            with self.subTest(name=name):
                self.assertGreater(log.index(f"save:begin:{key}"), -1)
                self.assertLess(log.index(f"save:begin:{key}"), log.index(name))
                self.assertGreater(log.index(f"save:settle:{key}"), log.index(f"{name}:done"))
                begin = next(
                    each.save
                    for each in port.saves
                    if isinstance(each.save, SaveEntry)
                    and each.save.point == "begin"
                    and each.save.entry.key == key
                )
                self.assertEqual(begin, SaveEntry(point="begin", entry=JournalEntry(key=key)))
                settle = next(
                    each
                    for each in port.saves
                    if isinstance(each.save, SaveEntry)
                    and each.save.point == "settle"
                    and each.save.entry.key == key
                )
                self.assertEqual(
                    settle.save,
                    SaveEntry(
                        point="settle",
                        entry=JournalEntry(key=key, outcome=Returned(value=f"{name} done")),
                    ),
                )
                result = next(
                    at
                    for at, event in enumerate(events)
                    if isinstance(event, ToolResultReported) and event.result.name == name
                )
                self.assertLessEqual(settle.yielded, result)
        self.assertEqual([entry for entry in log if "id-1:1:2" in entry], [])
        self.assertEqual(len([entry for entry in log if entry.startswith("save:begin")]), 2)
        self.assertLessEqual(most, 2)
        self.assertGreater(most, 1)

    async def test_external_call(self) -> None:
        """journals an external tool call that is not idempotent like a write call: a begin save
        precedes its execute, a settle save follows it, and a begun entry recovers as an unknown
        outcome (Regression: M5 judge finding C19, 52eb82d)
        """

        def notifier(turns: Turns, log: list[str]) -> Agent:
            return define_agent(
                name="notifier",
                model=ScriptedModel(turns),
                tools=[logged("notify", log, effect="external")],
                budget=Budget(max_steps=2),
                clock=FixedClock(),
                ids=SequentialIds(),
            )

        log: list[str] = []
        port = SavePortDouble(log=log)
        turns = [tool_turn([("c1", "notify", "{}")]), text_turn(["Sent."])]
        events = await port.collect(notifier(turns, log).run("Notify.", durable=port))
        self.assertTrue(ended_with(events, "end"))
        key = "id-1:1:0"
        self.assertEqual(
            [entry for entry in log if entry.startswith("notify") or entry.endswith(key)],
            [f"save:begin:{key}", "notify", "notify:done", f"save:settle:{key}"],
        )

        reply = checkpoint(port, "reply")
        recovered_log: list[str] = []
        recovered_port = SavePortDouble(journal=[JournalEntry(key=key)])
        recovered = await recovered_port.collect(
            notifier([], recovered_log).run(resume=reply, durable=recovered_port)
        )
        [request] = [event.request for event in interrupts_of(recovered)]
        self.assertEqual(
            (request.outcome_unknown, request.effect, request.call),
            (
                OutcomeUnknown(key=key),
                "external",
                ToolCall(call_id="c1", name="notify", input="{}"),
            ),
        )
        self.assertEqual(recovered_log, [])

    async def test_journaled_outcome(self) -> None:
        """FR-IK4: given a checkpoint at saved.point: 'reply' whose reply calls lookup and
        publish, with durable.journal holding publish's entry with a returned outcome V; the same
        with a coded outcome, when each is resumed, then publish's needsApproval and execute are
        not called and no begin is saved for it; the model's next request holds V (then the coded
        error) as publish's result; lookup executes once; the run ends end
        """
        state, key = await reply_checkpoint()
        outcomes: list[tuple[JournaledOutcome, JsonValue]] = [
            (Returned(value={"published": "V"}), {"published": "V"}),
            (
                Coded(code="tool_failed", message="The site refused it."),
                {"code": "tool_failed", "message": "The site refused it."},
            ),
        ]
        for outcome, sent_value in outcomes:
            with self.subTest(outcome=outcome):
                asked: list[str] = []
                resumed = publisher([text_turn(["Published."])], asked=asked)
                port = SavePortDouble(
                    log=resumed.log, journal=[JournalEntry(key=key, outcome=outcome)]
                )
                events = await port.collect(resumed.agent.run(resume=state, durable=port))
                self.assertEqual(asked, [])
                self.assertEqual(resumed.log.count("publish"), 0)
                self.assertEqual([e for e in resumed.log if e.startswith("save:begin")], [])
                self.assertEqual(resumed.log.count("lookup"), 1)
                self.assertIn(text_of(sent_value), tool_message_of(resumed.model.requests[0]))
                self.assertTrue(ended_with(events, "end"))

    async def test_unknown_outcome(self) -> None:
        """FR-IK5: given the checkpoint of FR-IK4 with publish's entry without outcome; the same
        where publish declares idempotent: true, when they are resumed, then the first ends
        interrupted with one request whose outcomeUnknown.key is the entry's key, whose effect is
        write and whose call is publish's; execute did not run. Resumed approved (after a JSON
        round trip), publish executes once with the same key, its begin carrying attempt equal to
        the request's requestId; resumed denied with a reason, the model receives the tool error
        tool_outcome_unknown with that reason and execute never runs; resumed approved with an
        input, run throws LugosConfigError. The idempotent variant never interrupts and executes
        once with the same key
        """
        state, key = await reply_checkpoint()
        journal = [JournalEntry(key=key)]
        first = publisher([])
        port = SavePortDouble(journal=journal)
        events = await port.collect(first.agent.run(resume=state, durable=port))
        asked = interrupts_of(events)
        self.assertEqual(len(asked), 1)
        unknown = asked[0]
        self.assertEqual(
            (unknown.request.outcome_unknown, unknown.request.effect, unknown.request.call),
            (OutcomeUnknown(key=key), "write", ToolCall(call_id="c2", name="publish", input="{}")),
        )
        self.assertEqual(first.log.count("publish"), 0)
        self.assertEqual(events[-1], RunFinished(stop_reason="interrupted"))
        interrupted = round_trip(unknown.state)
        request_id = unknown.request.request_id

        keys: list[str] = []
        approved = publisher([text_turn(["Published."])], keys=keys)
        approved_port = SavePortDouble(journal=journal)
        approvals: Approvals = {request_id: Approved()}
        done = await approved_port.collect(
            approved.agent.run(resume=interrupted, approvals=approvals, durable=approved_port)
        )
        self.assertTrue(ended_with(done, "end"))
        self.assertEqual(keys, [key])
        begin = next(each.save for each in approved_port.saves if each.save.point == "begin")
        self.assertEqual(
            begin, SaveEntry(point="begin", entry=JournalEntry(key=key, attempt=request_id))
        )

        denied = publisher([text_turn(["Not published."])])
        denied_port = SavePortDouble(journal=journal)
        reason = "Check the site first."
        await denied_port.collect(
            denied.agent.run(
                resume=interrupted,
                approvals={request_id: Denied(reason=reason)},
                durable=denied_port,
            )
        )
        self.assertEqual(denied.log.count("publish"), 0)
        self.assertIn(
            text_of({"code": "tool_outcome_unknown", "message": reason}),
            tool_message_of(denied.model.requests[0]),
        )

        edited = publisher([])
        with self.assertRaises(LugosConfigError):
            edited.agent.run(
                resume=interrupted,
                approvals={request_id: Approved(input={"id": "other"})},
                durable=SavePortDouble(journal=journal),
            )

        idempotent_keys: list[str] = []
        idempotent = publisher(
            [text_turn(["Published."])], publish_idempotent=True, keys=idempotent_keys
        )
        idempotent_port = SavePortDouble(journal=journal)
        again = await idempotent_port.collect(
            idempotent.agent.run(resume=state, durable=idempotent_port)
        )
        self.assertEqual(interrupts_of(again), [])
        self.assertTrue(ended_with(again, "end"))
        self.assertEqual(idempotent_keys, [key])

    async def test_retry_dies(self) -> None:
        """FR-IK6: given the approved resume of FR-IK5, whose save port stops answering after
        publish's begin (the process dies during the approved retry); a recovery from the same
        state and answers, with durable.journal holding that begin entry stamped with the
        approval's requestId, when the recovery runs, then it ends interrupted with a new
        unknown-outcome request (another requestId) for the same key; publish.execute has run
        twice in total (the original and the approved retry) and not a third time
        """
        keys: list[str] = []
        original = publisher([LOOKUP_AND_PUBLISH, text_turn(["Published."])], keys=keys)
        original_port = SavePortDouble()
        await original_port.collect(original.agent.run("Publish it.", durable=original_port))
        reply = checkpoint(original_port, "reply")
        key = f"{reply.run_id}:1:1"
        self.assertEqual(keys, [key])

        recovered = publisher([], keys=keys)
        port = SavePortDouble(journal=[JournalEntry(key=key)])
        asked = interrupts_of(await port.collect(recovered.agent.run(resume=reply, durable=port)))[
            0
        ]
        request_id = asked.request.request_id
        approvals: Approvals = {request_id: Approved()}

        dying = publisher([text_turn(["Published."])], keys=keys)
        begun = False
        died = asyncio.Event()

        def answer(save: Save, _index: int) -> SaveAnswer:
            nonlocal begun
            if not begun:
                begun = save.point == "begin"
                return "ok"
            died.set()
            return "never"

        dying_port = SavePortDouble(journal=[JournalEntry(key=key)], answer=answer)
        # The process dies: its run is abandoned, never resumed or returned.
        abandoned = asyncio.ensure_future(
            dying_port.collect(
                dying.agent.run(resume=asked.state, approvals=approvals, durable=dying_port)
            )
        )
        await died.wait()
        self.assertEqual(keys, [key, key])
        self.assertEqual(dying_port.saves[-1].save.point, "settle")

        recovery = publisher([], keys=keys)
        recovery_port = SavePortDouble(journal=[JournalEntry(key=key, attempt=request_id)])
        events = await recovery_port.collect(
            recovery.agent.run(resume=asked.state, approvals=approvals, durable=recovery_port)
        )
        again = interrupts_of(events)[0]
        self.assertEqual(events[-1], RunFinished(stop_reason="interrupted"))
        self.assertEqual(again.request.outcome_unknown, OutcomeUnknown(key=key))
        self.assertNotEqual(again.request.request_id, request_id)
        self.assertEqual(keys, [key, key])
        abandoned.cancel()


class CheckpointRecoveryTest(OfflineAsyncTestCase):
    """Durable runs: recovery from a checkpoint."""

    async def test_model_checkpoint(self) -> None:
        """FR-KP2: given a checkpoint at saved.point: 'model' with step 1 and worst case W; the
        same with maxOutputTokens equal to W's output tokens, when each is resumed, then the first
        emits, after run.started and before any model call, a usage event equal to W marked
        estimated; its next step.started is step 1 again; RunResult.usage is W plus the later
        replies' usage, marked estimated. The second ends with budget and makes no model call
        """
        for max_output_tokens in (None, 100):
            with self.subTest(max_output_tokens=max_output_tokens):
                budget = Budget(max_steps=2, max_output_tokens=max_output_tokens)

                def build(turns: Turns, budget: Budget = budget) -> tuple[ScriptedModel, Agent]:
                    model = ScriptedModel(turns)
                    agent = define_agent(
                        name="writer",
                        model=model,
                        budget=budget,
                        clock=FixedClock(),
                        ids=SequentialIds(),
                    )
                    return model, agent

                original_model, original = build([text_turn(["Draft."])])
                port = SavePortDouble()
                await port.collect(original.run("Write it.", durable=port))
                saved = checkpoint(port, "model")
                self.assertEqual((saved.step, saved.saved), (1, "model"))
                request = original_model.requests[0]
                w_in = request_byte_length(request)
                w_out = request.max_output_tokens or 0

                resumed_model, resumed = build([text_turn(["Draft."], 12, 4)])
                resumed_port = SavePortDouble()
                handle = resumed.run(resume=saved, durable=resumed_port)
                events = await resumed_port.collect(handle)
                if max_output_tokens is None:
                    self.assertEqual(
                        events[:3],
                        [
                            RunStarted(run_id=saved.run_id, agent="writer", model="test:scripted"),
                            UsageReported(
                                usage=Usage(input_tokens=w_in, output_tokens=w_out, estimated=True)
                            ),
                            StepStarted(step=1),
                        ],
                    )
                    self.assertEqual(len(resumed_model.requests), 1)
                    result = await handle.result
                    self.assertEqual(result.stop_reason, "end")
                    self.assertEqual(
                        result.usage,
                        Usage(input_tokens=w_in + 12, output_tokens=w_out + 4, estimated=True),
                    )
                else:
                    self.assertEqual(w_out, max_output_tokens)
                    self.assertEqual(events[-1], RunFinished(stop_reason="budget"))
                    self.assertEqual(resumed_model.requests, [])

    async def test_created_checkpoint_of_a_conversation(self) -> None:
        """recovers a conversation run from its created checkpoint by loading its history before
        the first model call (Regression: M5 judge finding C46, 52eb82d)
        """
        prior = ConversationExchange(run_id="r0", input="Earlier?", output="Earlier.")

        def build() -> tuple[ScriptedModel, ConversationStoreDouble, Agent]:
            model = ScriptedModel([text_turn(["Now."])])
            store = ConversationStoreDouble()
            store.exchanges["t"] = [prior]
            agent = define_agent(
                name="chatter",
                model=model,
                budget=Budget(max_steps=1),
                clock=FixedClock(),
                ids=SequentialIds(),
            )
            return model, store, agent

        original_model, original_store, original = build()
        port = SavePortDouble()
        await port.collect(
            original.run(
                "Now?", durable=port, conversation=Conversation(store=original_store, id="t")
            )
        )
        created = checkpoint(port, "created")

        model, store, agent = build()
        recovered_port = SavePortDouble()
        events = await recovered_port.collect(
            agent.run(
                resume=created, durable=recovered_port, conversation=Conversation(store=store)
            )
        )
        self.assertTrue(ended_with(events, "end"))
        self.assertEqual(store.calls[0], StoreCall("load", "t", last=10))
        self.assertIn(
            "Earlier?", json.dumps([message_to_json(m) for m in model.requests[0].messages])
        )
        self.assertEqual(model.requests[0].messages, original_model.requests[0].messages)

    async def test_reply_checkpoints(self) -> None:
        """FR-KP3: given reply checkpoints of: a text reply with streamText: 'held'; the same
        with live text; a JSON reply of an agent with an output schema; an endOn reply calling the
        end tool; each run uncrashed for comparison, when each is resumed, then no model call is
        made. The held run emits the held text.delta once and the live run emits none, both
        ending end with the text; the JSON run checks the output again and ends with the
        uncrashed output; the endOn run runs the end tool and ends with its value; each appends
        one exchange
        """
        answer_tool = Tool[JsonValue](
            name="answer",
            description="Gives the answer.",
            input_schema={"type": "object"},
            effect="read",
            execute=lambda value, _ctx: {"answered": value},
        )
        checks: list[JsonValue] = []

        def check(value: JsonValue) -> JsonValue:
            checks.append(value)
            return value

        validate = schema(check, "never")
        text = text_turn(["Kept ", "text."])

        def held(model: ModelPort) -> Agent:
            return define_agent(
                name="replier", budget=Budget(max_steps=2), model=model, stream_text="held"
            )

        def live(model: ModelPort) -> Agent:
            return define_agent(name="replier", budget=Budget(max_steps=2), model=model)

        def structured(model: ModelPort) -> Agent:
            return define_agent(
                name="replier",
                budget=Budget(max_steps=2),
                model=model,
                output=OutputSchema(schema={"type": "object"}, validate=validate),
            )

        def ending(model: ModelPort) -> Agent:
            return define_agent(
                name="replier",
                budget=Budget(max_steps=2),
                model=model,
                tools=[answer_tool],
                end_on="answer",
            )

        kinds: list[tuple[str, list[ModelStreamPart], Callable[[ModelPort], Agent]]] = [
            ("held", text, held),
            ("live", text, live),
            ("json", text_turn(['{"answer":', "42}"]), structured),
            ("endOn", tool_turn([("c1", "answer", '{"n":1}')]), ending),
        ]
        for name, turn, make in kinds:
            with self.subTest(name):
                store = ConversationStoreDouble()
                port = SavePortDouble()
                uncrashed = await port.collect(
                    make(ScriptedModel([turn])).run(
                        "Answer.", durable=port, conversation=Conversation(store=store, id="t")
                    )
                )
                saved = checkpoint(port, "reply")

                model = ScriptedModel([])
                resumed_store = ConversationStoreDouble()
                resumed_port = SavePortDouble()
                checks.clear()
                events = await resumed_port.collect(
                    make(model).run(
                        resume=saved,
                        durable=resumed_port,
                        conversation=Conversation(store=resumed_store),
                    )
                )
                self.assertEqual(model.requests, [])
                self.assertEqual(events[-1], uncrashed[-1])
                deltas = [event.delta for event in events if isinstance(event, TextDelta)]
                if name == "held":
                    self.assertEqual(deltas, ["Kept text."])
                if name in ("live", "endOn"):
                    self.assertEqual(deltas, [])
                if name == "json":
                    self.assertEqual(checks, [{"answer": 42}])
                if name == "endOn":
                    self.assertEqual(
                        events[-1],
                        RunFinished(stop_reason="end", output={"answered": {"n": 1}}),
                    )
                self.assertEqual([call.method for call in resumed_store.calls], ["append"])


class LostLeaseDuringToolsTest(OfflineAsyncTestCase):
    """Durable runs: lost leases during tool calls."""

    async def test_lost_begin(self) -> None:
        """FR-LS3: given a durable run with maxParallelTools: 2 whose reply calls publish,
        archive and send (all write); the save port answers lost to archive's begin while publish
        executes, when it runs, then send never executes; publish's execution settles but no
        settle save is made for it; there is no save after the lost one; the run ends with
        run.error lease_lost
        """
        log: list[str] = []
        release = asyncio.Event()
        started = asyncio.Event()

        async def hold() -> None:
            started.set()
            await release.wait()

        agent = define_agent(
            name="publisher",
            model=ScriptedModel(
                [
                    tool_turn(
                        [("c1", "publish", "{}"), ("c2", "archive", "{}"), ("c3", "send", "{}")]
                    )
                ]
            ),
            tools=[logged("publish", log, hold=hold), logged("archive", log), logged("send", log)],
            max_parallel_tools=2,
            budget=Budget(max_steps=2),
            clock=FixedClock(),
            ids=SequentialIds(),
        )

        def answer(save: Save, _index: int) -> SaveAnswer:
            if isinstance(save, SaveEntry) and save.point == "begin":
                return "lost" if save.entry.key == "id-1:1:1" else "ok"
            return "ok"

        port = SavePortDouble(log=log, answer=answer)
        running = asyncio.ensure_future(
            port.collect(agent.run("Publish everything.", durable=port))
        )
        # The run ends while publish still executes; publish settles only afterwards.
        await started.wait()
        for _ in range(500):
            if running.done():
                break
            await asyncio.sleep(0)
        try:
            self.assertTrue(running.done())
        finally:
            release.set()
        events = await running
        last = events[-1]
        assert isinstance(last, RunFailed)
        self.assertEqual(last.error.code, "lease_lost")
        await ticks(10)
        self.assertIn("publish:done", log)
        self.assertEqual([entry for entry in log if entry in ("send", "archive")], [])
        self.assertEqual([entry for entry in log if entry.startswith("save:settle")], [])
        self.assertEqual(
            [entry for entry in log if entry.startswith("save:")][-1], "save:begin:id-1:1:1"
        )

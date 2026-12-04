# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/acceptance/durable-runs.test.ts
"""Durable runs, the core half (ADR 0008, sections 2 to 4).

Save points, idempotency keys and the run's answers to a save port that loses its lease or fails.
"""

import asyncio
import json
from collections.abc import AsyncIterator, Callable, Sequence
from dataclasses import dataclass

from lugos.core import (
    AbortController,
    AbortSignal,
    Agent,
    AgentEvent,
    Approved,
    Budget,
    Conversation,
    Deny,
    ErrorEnd,
    FinishPart,
    FinishReason,
    Interrupted,
    LugosConfigError,
    Middleware,
    ModelRequest,
    ModelStreamPart,
    RunFailed,
    RunFinished,
    RunHandle,
    RunStarted,
    Save,
    SaveEnd,
    SaveEntry,
    SaveState,
    SerializedRunState,
    StopEnd,
    StopReason,
    TextDelta,
    TextDeltaPart,
    TextPart,
    Tool,
    ToolContext,
    UserMessage,
    define_agent,
    run_state_from_json,
    run_state_to_json,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.conversation_store import ConversationStoreDouble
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


class LoggedModel:
    """A scripted model that appends `model` to `log` at each model call."""

    def __init__(self, turns: Turns, log: list[str]) -> None:
        """Wrap a scripted model."""
        self._inner = ScriptedModel(turns)
        self.id = self._inner.id
        self._log = log

    def calls(self) -> int:
        """Count the number of model calls."""
        return len(self._inner.requests)

    def stream(self, request: ModelRequest, signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
        """Log, then stream."""
        self._log.append("model")
        return self._inner.stream(request, signal)


def lookup(log: list[str], needs_approval: bool = False) -> Tool[object]:
    """Return a `read` tool that logs `tool:lookup`; `needs_approval` makes it interrupt."""

    def execute(_input: object, _ctx: ToolContext) -> str:
        log.append("tool:lookup")
        return "found"

    return Tool(
        name="lookup",
        description="Looks a title up.",
        input_schema={"type": "object"},
        effect="read",
        needs_approval=needs_approval,
        execute=execute,
    )


CALLING = tool_turn([("c1", "lookup", "{}")])


@dataclass
class Scenario:
    """A held-text agent over `lookup`, a conversation store and the model, with a logging port."""

    log: list[str]
    model: LoggedModel
    store: ConversationStoreDouble
    port: SavePortDouble
    agent: Agent

    def run(self, durable: bool = True, signal: AbortSignal | None = None) -> RunHandle:
        """Run on `Find the title.` in conversation `thread-1`."""
        return self.agent.run(
            "Find the title.",
            conversation=Conversation(store=self.store, id="thread-1"),
            durable=self.port if durable else None,
            signal=signal,
        )


def scenario(
    turns: Turns | None = None,
    needs_approval: bool = False,
    answer: Callable[[Save, int], SaveAnswer] | None = None,
    budget: Budget | None = None,
    middleware: Sequence[Middleware] = (),
) -> Scenario:
    """Build the librarian scenario."""
    log: list[str] = []
    model = LoggedModel(turns or [CALLING, text_turn(["Found it."])], log)
    store = ConversationStoreDouble(log=log)
    port = SavePortDouble(answer=answer, log=log)
    agent = define_agent(
        name="librarian",
        model=model,
        tools=[lookup(log, needs_approval)],
        budget=budget or Budget(max_steps=4),
        stream_text="held",
        middleware=middleware,
        clock=FixedClock(),
        ids=SequentialIds(),
    )
    return Scenario(log, model, store, port, agent)


def index_of(events: Sequence[AgentEvent], kind: type) -> int:
    """Return the place of the first event of a kind, or -1."""
    return next((at for at, event in enumerate(events) if isinstance(event, kind)), -1)


def state_of(save: Save | None) -> SerializedRunState | None:
    """Return the state a save carries."""
    return save.state if isinstance(save, (SaveState, SaveEnd)) else None


def points(port: SavePortDouble) -> list[str]:
    """Return the points of a port's saves."""
    return [each.save.point for each in port.saves]


class SavePointsTest(OfflineAsyncTestCase):
    """Durable runs: save points."""

    async def test_save_points(self) -> None:
        """FR-RS3: given an agent with a conversation store double, streamText: 'held', a lookup
        (read) tool, a script whose step 1 calls it and whose step 2 ends with text, and durable
        set to the save port double; the same run without durable; a variant whose tool needs
        approval, when they run, then with the port the saves are, in order: created (the run's
        first state) before run.started is yielded; model before each model call; reply before
        the reply's held text.delta and before any tool runs; the conversation append; end with {
        stopReason: 'end', output }, output equal to the stored exchange's, before run.finished
        is yielded; no save carries a journal entry for lookup; without durable, the events are
        identical (ids normalised) and nothing is saved; the approval variant saves interrupt with
        the interrupt state before its interrupt event
        """
        durable = scenario()
        events = await durable.port.collect(durable.run())
        saves = durable.port.saves
        self.assertEqual(
            durable.log,
            [
                "save:created",
                "load",
                "save:model",
                "model",
                "save:reply",
                "tool:lookup",
                "save:model",
                "model",
                "save:reply",
                "append",
                "save:end",
            ],
        )
        created, model1, _, model2, reply2, ended = saves
        self.assertEqual(created.yielded, 0)
        first = state_of(created.save)
        assert first is not None
        self.assertEqual(
            (first.version, first.run_id, first.agent, first.step), (1, "id-1", "librarian", 0)
        )
        self.assertEqual(first.saved, "created")
        self.assertEqual(
            first.messages, (UserMessage(content=(TextPart(text="Find the title."),)),)
        )
        for model in (model1, model2):
            state = state_of(model.save)
            self.assertEqual(None if state is None else state.saved, "model")
        delta = index_of(events, TextDelta)
        self.assertGreater(delta, -1)
        self.assertLessEqual(reply2.yielded, delta)
        reply_state = state_of(reply2.save)
        self.assertEqual(None if reply_state is None else reply_state.saved, "reply")
        self.assertEqual(
            [exchange.output for exchange in durable.store.exchanges["thread-1"]], ["Found it."]
        )
        assert isinstance(ended.save, SaveEnd)
        self.assertEqual(ended.save.end, StopEnd(stop_reason="end", output="Found it."))
        self.assertLessEqual(ended.yielded, index_of(events, RunFinished))
        self.assertFalse(any(isinstance(each.save, SaveEntry) for each in saves))

        plain = scenario()
        self.assertEqual(await collect(plain.run(False)), events)
        self.assertEqual(plain.port.saves, [])

        asking = scenario(needs_approval=True)
        interrupted = await asking.port.collect(asking.run())
        self.assertEqual(points(asking.port), ["created", "model", "reply", "interrupt"])
        asked = interrupted[index_of(interrupted, Interrupted)]
        assert isinstance(asked, Interrupted)
        saved = asking.port.saves[-1]
        self.assertEqual(state_of(saved.save), asked.state)
        self.assertLessEqual(saved.yielded, index_of(interrupted, Interrupted))

    async def test_refused_and_aborted(self) -> None:
        """FR-RS4: given a resume of a checkpoint without durable; a durable run whose signal
        aborted before it starts, when run is called, then the resume throws LugosConfigError,
        with no save and no model call; the aborted run ends aborted with no save
        """
        source = scenario()
        await source.port.collect(source.run())
        checkpoint = state_of(
            next(each.save for each in source.port.saves if each.save.point == "reply")
        )
        assert checkpoint is not None and checkpoint.saved == "reply"

        resumed = scenario()
        with self.assertRaises(LugosConfigError):
            resumed.agent.run(resume=checkpoint, conversation=Conversation(store=resumed.store))
        self.assertEqual(resumed.model.calls(), 0)
        self.assertEqual(resumed.port.saves, [])

        aborted = scenario()
        controller = AbortController()
        controller.abort()
        events = await aborted.port.collect(aborted.run(True, controller.signal))
        self.assertEqual(
            events,
            [
                RunStarted(run_id="id-1", agent="librarian", model="test:scripted"),
                RunFinished(stop_reason="aborted"),
            ],
        )
        self.assertEqual(aborted.port.saves, [])
        self.assertEqual(aborted.model.calls(), 0)

    async def test_ends_and_failed_saves(self) -> None:
        """FR-RS5: given durable runs that end end, max_steps, budget, denied (a beforeModel
        deny), aborted (an abort during a model call) and with run.error (model_incomplete); a run
        whose save port rejects at the reply save; one whose port throws there, when they run,
        then each of the first six saves end once, with its stop reason (and output for end) or
        its error, before its terminal event; the last two end with run.error code
        run_store_failed, after run.started, with no later save, no tool call, no model call and
        no conversation append
        """
        cut: list[ModelStreamPart] = [
            TextDeltaPart(delta="Cut"),
            FinishPart(finish_reason=FinishReason(unified="length")),
        ]
        cases: list[tuple[Scenario, StopReason | None]] = [
            (scenario(), "end"),
            (scenario(budget=Budget(max_steps=1)), "max_steps"),
            (scenario(budget=Budget(max_steps=4, max_input_tokens=1)), "budget"),
            (
                scenario(middleware=[Middleware(before_model=lambda _ctx: Deny(reason="quota"))]),
                "denied",
            ),
            (scenario(turns=[cut]), None),
        ]
        for setup, reason in cases:
            with self.subTest(reason=reason):
                events = await setup.port.collect(setup.run())
                ends = [each for each in setup.port.saves if each.save.point == "end"]
                self.assertEqual(len(ends), 1)
                last = setup.port.saves[-1].save
                assert isinstance(last, SaveEnd)
                if reason is None:
                    assert isinstance(last.end, ErrorEnd)
                    self.assertEqual(last.end.error.code, "model_incomplete")
                else:
                    output = "Found it." if reason == "end" else None
                    expected = (
                        StopEnd(stop_reason="end", output=output)
                        if output
                        else StopEnd(stop_reason=reason)
                    )
                    self.assertEqual(last.end, expected)
                self.assertEqual(ends[0].yielded, len(events) - 1)

        controller = AbortController()

        class AbortingModel:
            id = "test:scripted"

            async def stream(
                self, request: ModelRequest, signal: AbortSignal
            ) -> AsyncIterator[ModelStreamPart]:
                controller.abort()
                await asyncio.get_running_loop().create_future()
                yield TextDeltaPart(delta="never")

        stuck = scenario()
        aborting_model = AbortingModel()
        aborting = define_agent(
            name="librarian",
            model=aborting_model,
            budget=Budget(max_steps=2),
            clock=FixedClock(),
            ids=SequentialIds(),
        )
        aborted_events = await stuck.port.collect(
            aborting.run("Go.", durable=stuck.port, signal=controller.signal, model=aborting_model)
        )
        self.assertEqual(aborted_events[-1], RunFinished(stop_reason="aborted"))
        self.assertEqual(points(stuck.port), ["created", "model", "end"])
        final = stuck.port.saves[-1]
        assert isinstance(final.save, SaveEnd)
        self.assertEqual(final.save.end, StopEnd(stop_reason="aborted"))
        self.assertEqual(final.yielded, len(aborted_events) - 1)

        for answer in ("reject", "throw"):
            with self.subTest(answer=answer):

                def at_reply(save: Save, _index: int, answer: SaveAnswer = answer) -> SaveAnswer:
                    return answer if save.point == "reply" else "ok"

                failing = scenario(answer=at_reply)
                events = await failing.port.collect(failing.run())
                self.assertIsInstance(events[0], RunStarted)
                last_event = events[-1]
                assert isinstance(last_event, RunFailed)
                self.assertEqual(last_event.error.code, "run_store_failed")
                self.assertEqual(failing.log[-1], "save:reply")
                self.assertEqual(failing.log.count("model"), 1)
                self.assertEqual([call.method for call in failing.store.calls], ["load"])


class IdempotencyKeysTest(OfflineAsyncTestCase):
    """Durable runs: idempotency keys."""

    async def test_keys(self) -> None:
        """FR-IK1: given tools that record ctx.idempotencyKey; a run whose step 1 calls two
        tools and step 2 one tool, through a provider double that repeats the callId c1 in both
        steps; a second run of the same script; a run interrupted for approval of its second call,
        whose state goes through a JSON round trip and resumes approved; each without durable,
        when they run, then the keys are <runId>:1:0, <runId>:1:1 and <runId>:2:0; the second
        run's keys share none with the first's; the resumed call executes with the key of its
        original step and index
        """

        def keyed(turns: Turns, asking: bool = False) -> tuple[list[str], Agent]:
            keys: list[str] = []

            def tool(name: str, needs_approval: bool = False) -> Tool[object]:
                def execute(_input: object, ctx: ToolContext) -> str:
                    keys.append(f"{name}={ctx.idempotency_key}")
                    return "done"

                return Tool(
                    name=name,
                    description=f"The {name} tool.",
                    input_schema={"type": "object"},
                    effect="write",
                    needs_approval=needs_approval,
                    execute=execute,
                )

            agent = define_agent(
                name="keeper",
                model=ScriptedModel(turns),
                tools=[tool("a"), tool("b", asking), tool("c")],
                budget=Budget(max_steps=4),
                clock=FixedClock(),
                ids=SequentialIds(),
            )
            return keys, agent

        two_then_one: list[list[ModelStreamPart]] = [
            tool_turn([("c1", "a", "{}"), ("c2", "b", "{}")]),
            tool_turn([("c1", "c", "{}")]),
            text_turn(["Done."]),
        ]
        keys, agent = keyed([*two_then_one, *two_then_one])
        self.assertEqual((await agent.run("Go.").result).stop_reason, "end")
        first_keys = list(keys)
        # The run's id is the first id; each model call takes one more for its message id.
        self.assertEqual(first_keys, ["a=id-1:1:0", "b=id-1:1:1", "c=id-1:2:0"])
        keys.clear()
        await agent.run("Again.").result
        self.assertEqual(len(keys), 3)

        def key_of(entry: str) -> str:
            return entry[entry.index("=") + 1 :]

        self.assertEqual([k for k in map(key_of, keys) if k in map(key_of, first_keys)], [])
        second_run = key_of(keys[0]).split(":")[0]
        self.assertEqual(
            [key_of(entry) for entry in keys],
            [f"{second_run}:1:0", f"{second_run}:1:1", f"{second_run}:2:0"],
        )

        asking_keys, asking = keyed(two_then_one, True)
        interrupted = await asking.run("Go.").result
        self.assertEqual(interrupted.stop_reason, "interrupted")
        self.assertEqual(asking_keys, ["a=id-1:1:0"])
        assert interrupted.state is not None
        state = run_state_from_json(json.loads(json.dumps(run_state_to_json(interrupted.state))))
        approvals = {state.approvals[0].request_id: Approved()}
        resumed = await asking.run(resume=state, approvals=approvals).result
        self.assertEqual(resumed.stop_reason, "end")
        self.assertEqual(asking_keys, ["a=id-1:1:0", "b=id-1:1:1", "c=id-1:2:0"])


class LostLeasesTest(OfflineAsyncTestCase):
    """Durable runs: lost leases."""

    async def test_lost_lease(self) -> None:
        """FR-LS2: given a durable run whose save port answers lost to, in turn, the created,
        model, reply, interrupt and end saves, when they run, then each ends with run.error code
        lease_lost, a value, emitted after run.started (also for the created save); after the
        lost save there is no other save, no model call, no tool call, no conversation append and
        no run.finished
        """
        for point in ("created", "model", "reply", "interrupt", "end"):
            with self.subTest(point=point):

                def lose(save: Save, _index: int, point: str = point) -> SaveAnswer:
                    return "lost" if save.point == point else "ok"

                lost = scenario(needs_approval=point == "interrupt", answer=lose)
                events = await lost.port.collect(lost.run())
                self.assertIsInstance(events[0], RunStarted)
                last = events[-1]
                assert isinstance(last, RunFailed)
                self.assertEqual(last.error.code, "lease_lost")
                self.assertFalse(any(isinstance(e, (RunFinished, Interrupted)) for e in events))
                self.assertEqual(lost.log[-1], f"save:{point}")
                self.assertEqual(lost.log.count(f"save:{point}"), 1)

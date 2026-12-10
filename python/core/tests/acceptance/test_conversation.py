# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/acceptance/conversation.test.ts
"""Conversations (ADR 0007, section 3): history from the store only, appended at the end."""

import asyncio
import json
from collections.abc import AsyncIterator, Sequence

from lugos.core import (
    AbortController,
    AbortSignal,
    Agent,
    AgentEvent,
    Approved,
    AssistantMessage,
    Budget,
    Conversation,
    ConversationExchange,
    Deny,
    ErrorPart,
    JsonValue,
    LugosConfigError,
    Message,
    Middleware,
    ModelRequest,
    ModelStreamPart,
    OutputSchema,
    RunFailed,
    RunFinished,
    RunStarted,
    SystemMessage,
    TextPart,
    Tool,
    UsageReported,
    UserMessage,
    define_agent,
    run_state_from_json,
    run_state_to_json,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.conversation_store import ConversationStoreDouble
from ..support.scripted_model import (
    FixedClock,
    ScriptedModel,
    SequentialIds,
    collect,
    schema,
    text_turn,
    tool_turn,
)

Turns = Sequence[Sequence[ModelStreamPart]]


def tool(name: str, needs_approval: bool = False) -> Tool[object]:
    """Return a read tool that returns a card."""
    return Tool(
        name=name,
        description=f"The {name} tool.",
        input_schema={"type": "object"},
        effect="read",
        needs_approval=needs_approval,
        execute=lambda _input, _ctx: {"card": f"{name} card"},
    )


def chat(
    turns: Turns, tools: Sequence[Tool[object]] = (), max_steps: int = 4
) -> tuple[Agent, ScriptedModel]:
    """Return a text agent with instructions over a scripted model and the given tools."""
    model = ScriptedModel(turns)
    agent = define_agent(
        name="chat",
        instructions="Be brief.",
        model=model,
        tools=tools,
        budget=Budget(max_steps=max_steps),
        clock=FixedClock(),
        ids=SequentialIds(),
    )
    return agent, model


def user(value: str) -> Message:
    """Return a user text message."""
    return UserMessage(content=(TextPart(text=value),))


def assistant(value: str) -> Message:
    """Return an assistant text message."""
    return AssistantMessage(content=(TextPart(text=value),))


def run_id_of(events: Sequence[AgentEvent]) -> str | None:
    """Return the run id of a run's events."""
    first = events[0]
    return first.run_id if isinstance(first, RunStarted) else None


class CountingModel:
    """A model that logs `model` at each model call, then delegates."""

    def __init__(self, inner: ScriptedModel, log: list[str]) -> None:
        """Wrap `inner`."""
        self.id = inner.id
        self._inner = inner
        self._log = log

    def stream(self, request: ModelRequest, signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
        """Log, then stream the inner model."""
        self._log.append("model")
        return self._inner.stream(request, signal)


class ConversationTest(OfflineAsyncTestCase):
    """Conversations."""

    async def test_history(self) -> None:
        """FR-CV1: given an agent with instructions and a conversation store, a text run, an
        endOn run with a JSON object output and an output schema that transforms into a Date,
        when a second run of the same conversation starts, then its first request holds the system
        message, the stored exchanges as user and assistant messages and the new input, and the
        store holds each run input and output, JSON values before any transform
        """
        store = ConversationStoreDouble()
        conversation = Conversation(store=store, id="c1")
        agent, model = chat([text_turn(["O1"]), text_turn(["O2"])])
        first = await collect(agent.run("Q1", conversation=conversation))
        second = await collect(agent.run("Q2", conversation=conversation))
        self.assertEqual(
            model.requests[1].messages,
            (SystemMessage(content="Be brief."), user("Q1"), assistant("O1"), user("Q2")),
        )
        one, two = store.exchanges["c1"]
        self.assertEqual(
            one, ConversationExchange(run_id=run_id_of(first) or "", input="Q1", output="O1")
        )
        self.assertEqual(
            two, ConversationExchange(run_id=run_id_of(second) or "", input="Q2", output="O2")
        )
        self.assertNotEqual(run_id_of(second), run_id_of(first))

        card: JsonValue = {"title": "Ada", "year": 1843}
        end_model = ScriptedModel(
            [tool_turn([("a1", "answer", json.dumps(card))]), tool_turn([("a2", "answer", "{}")])]
        )
        answer = Tool[JsonValue](
            name="answer",
            description="The answer tool.",
            input_schema={"type": "object"},
            effect="read",
            execute=lambda value, _ctx: value,
        )
        ender = define_agent(
            name="ender",
            model=end_model,
            tools=[answer],
            end_on="answer",
            budget=Budget(max_steps=2),
            ids=SequentialIds(),
        )
        end_store = ConversationStoreDouble()
        await ender.run("Who?", conversation=Conversation(store=end_store, id="c2")).result
        await ender.run("And?", conversation=Conversation(store=end_store, id="c2")).result
        self.assertEqual(end_store.exchanges["c2"][0].output, card)
        self.assertEqual(
            end_model.requests[1].messages[:2],
            (user("Who?"), assistant(json.dumps(card, separators=(",", ":")))),
        )

        # The output validator gives JSON in Python: the transform makes another JSON value.
        def dated(value: JsonValue) -> JsonValue:
            if isinstance(value, dict) and isinstance(value.get("at"), str):
                at = value["at"]
                assert isinstance(at, str)
                return {"day": at[:10]}
            return None

        date_store = ConversationStoreDouble()
        dater = define_agent(
            name="dater",
            model=ScriptedModel([text_turn(['{"at":"2026-11-30T00:00:00.000Z"}'])]),
            output=OutputSchema(schema={"type": "object"}, validate=schema(dated, "not a date")),
            budget=Budget(max_steps=1),
        )
        result = await dater.run(
            "When?", conversation=Conversation(store=date_store, id="c3")
        ).result
        self.assertEqual(result.output, {"day": "2026-11-30"})
        self.assertEqual(date_store.exchanges["c3"][0].output, {"at": "2026-11-30T00:00:00.000Z"})

    async def test_appends_only_on_end(self) -> None:
        """FR-CV2: given runs with a conversation that end denied, aborted, max_steps, budget,
        run.error or interrupted then resumed, and runs aborted during or before their append,
        when they finish, then only runs ending with end append, the resume appends under the
        original id after one load, an abort during the append still ends with end and an abort
        before it ends with aborted and no append
        """
        store = ConversationStoreDouble()
        conversation = Conversation(store=store, id="c1")
        denying = define_agent(
            name="denier",
            model=ScriptedModel([]),
            middleware=[Middleware(before_model=lambda _ctx: Deny(reason="no"))],
            budget=Budget(max_steps=1),
        )
        aborted = AbortController()
        aborted.abort()
        failing: list[ModelStreamPart] = [ErrorPart(error=RuntimeError("down"))]
        ends = [
            await denying.run("Q", conversation=conversation).result,
            await chat([])[0].run("Q", conversation=conversation, signal=aborted.signal).result,
            await chat([tool_turn([("t1", "look", "{}")])], [tool("look")], 1)[0]
            .run("Q", conversation=conversation)
            .result,
            await define_agent(
                name="tight",
                model=ScriptedModel([]),
                budget=Budget(max_steps=1, max_input_tokens=1),
            )
            .run("Q", conversation=conversation)
            .result,
            await chat([failing])[0].run("Q", conversation=conversation).result,
        ]
        self.assertEqual(
            [end.stop_reason or (end.error and end.error.name) for end in ends],
            ["denied", "aborted", "max_steps", "budget", "RuntimeError"],
        )
        self.assertEqual(store.exchanges, {})

        log: list[str] = []
        resumable = ConversationStoreDouble(log=log)
        agent, model = chat(
            [tool_turn([("p1", "publish", "{}")]), text_turn(["Published."])],
            [tool("publish", True)],
        )
        counting = CountingModel(model, log)
        paused = await agent.run(
            "Publish.", conversation=Conversation(store=resumable, id="c9"), model=counting
        ).result
        self.assertEqual(paused.stop_reason, "interrupted")
        self.assertEqual(resumable.exchanges, {})
        assert paused.state is not None
        request_id = paused.state.approvals[0].request_id
        resumed = await agent.run(
            resume=run_state_from_json(json.loads(json.dumps(run_state_to_json(paused.state)))),
            approvals={request_id: Approved()},
            conversation=Conversation(store=resumable),
            model=counting,
        ).result
        self.assertEqual(resumed.stop_reason, "end")
        self.assertEqual(
            resumable.exchanges["c9"],
            [
                ConversationExchange(
                    run_id=paused.state.run_id, input="Publish.", output="Published."
                )
            ],
        )
        self.assertEqual(log, ["load", "model", "model", "append"])

        controller = AbortController()
        latch = asyncio.Event()

        async def before_append() -> None:
            controller.abort()
            latch.set()
            await latch.wait()

        slow = ConversationStoreDouble(before_append=before_append)
        during = await collect(
            chat([text_turn(["Kept."])])[0].run(
                "Q", conversation=Conversation(store=slow, id="c4"), signal=controller.signal
            )
        )
        self.assertEqual(during[-1], RunFinished(stop_reason="end", output="Kept."))
        self.assertEqual(len(slow.exchanges["c4"]), 1)

        early = AbortController()
        untouched = ConversationStoreDouble()
        before: list[AgentEvent] = []
        async for event in chat([text_turn(["Lost."])])[0].run(
            "Q", conversation=Conversation(store=untouched, id="c5"), signal=early.signal
        ):
            before.append(event)
            # The model call is over and the append is issued in the same transition as this event.
            if isinstance(event, UsageReported):
                early.abort()
        self.assertEqual(before[-1], RunFinished(stop_reason="aborted"))
        self.assertEqual([call.method for call in untouched.calls], ["load"])

    async def test_refused_options(self) -> None:
        """FR-CV3: given a new run with a conversation and no or an empty id, a resume of a
        conversation run without a conversation or with another id, and a run without a
        conversation resumed with a store, when run is called, then the first four throw
        LugosConfigError with no store call and the last resumes normally with no store call
        """
        store = ConversationStoreDouble()
        agent, _ = chat([text_turn(["Hi."])])
        with self.assertRaises(LugosConfigError):
            agent.run("Q", conversation=Conversation(store=store))
        with self.assertRaises(LugosConfigError):
            agent.run("Q", conversation=Conversation(store=store, id=""))

        approval = [tool_turn([("p1", "publish", "{}")]), text_turn(["Done."])]
        first, _ = chat(approval, [tool("publish", True)])
        paused = await first.run(
            "Publish.", conversation=Conversation(store=ConversationStoreDouble(), id="c1")
        ).result
        resume = paused.state
        assert resume is not None
        approvals = {resume.approvals[0].request_id: Approved()}
        with self.assertRaises(LugosConfigError):
            first.run(resume=resume, approvals=approvals)
        with self.assertRaises(LugosConfigError):
            first.run(
                resume=resume, approvals=approvals, conversation=Conversation(store=store, id="c2")
            )
        self.assertEqual(store.calls, [])

        plain, _ = chat(approval, [tool("publish", True)])
        plain_paused = await plain.run("Publish.").result
        assert plain_paused.state is not None
        resumed = await plain.run(
            resume=plain_paused.state,
            approvals={plain_paused.state.approvals[0].request_id: Approved()},
            conversation=Conversation(store=store),
        ).result
        self.assertEqual((resumed.stop_reason, resumed.output), ("end", "Done."))
        self.assertEqual(store.calls, [])

    async def test_last_and_failures(self) -> None:
        """FR-CV4: given a store holding 25 exchanges for c1, runs with last: 3 and without last,
        a store whose load rejects and one whose append rejects, when runs with id c1 start, then
        load receives last 3 then 10, the first request holds exactly the returned exchanges as
        alternating user and assistant messages after the system message, and a rejection ends the
        run with run.error conversation_failed, with no model call after a failed load and no
        run.finished after a failed append
        """
        held = [
            ConversationExchange(run_id=f"r{at}", input=f"Q{at}", output=f"O{at}")
            for at in range(25)
        ]

        def history(start: int) -> list[Message]:
            return [
                message
                for exchange in held[start:]
                for message in (user(str(exchange.input)), assistant(str(exchange.output)))
            ]

        queries: list[int | None] = []
        for last, start in ((3, 22), (None, 15)):
            with self.subTest(last=last):
                store = ConversationStoreDouble()
                store.exchanges["c1"] = list(held)
                agent, model = chat([text_turn(["New."])])
                await agent.run(
                    "Next?", conversation=Conversation(store=store, id="c1", last=last)
                ).result
                self.assertEqual(
                    list(model.requests[0].messages),
                    [SystemMessage(content="Be brief."), *history(start), user("Next?")],
                )
                queries.extend(call.last for call in store.calls if call.method == "load")
        self.assertEqual(queries, [3, 10])

        failed_load, failed_model = chat([text_turn(["Never."])])
        load_events = await collect(
            failed_load.run(
                "Q", conversation=Conversation(store=ConversationStoreDouble(fail="load"), id="c1")
            )
        )
        last_load = load_events[-1]
        assert isinstance(last_load, RunFailed)
        self.assertEqual(last_load.error.code, "conversation_failed")
        self.assertEqual(failed_model.requests, [])

        failed_append, _ = chat([text_turn(["Lost."])])
        append_events = await collect(
            failed_append.run(
                "Q",
                conversation=Conversation(store=ConversationStoreDouble(fail="append"), id="c1"),
            )
        )
        last_append = append_events[-1]
        assert isinstance(last_append, RunFailed)
        self.assertEqual(last_append.error.code, "conversation_failed")
        self.assertFalse(any(isinstance(event, RunFinished) for event in append_events))

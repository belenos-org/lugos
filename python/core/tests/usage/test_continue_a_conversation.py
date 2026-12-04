# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/usage/continue-a-conversation.test.ts
"""Continue a conversation.

Task: keep a chat's history across runs. The application supplies a ConversationStore (here an
in-memory one written in a few lines); each run of a conversation loads its last exchanges
before the first model call and appends its own exchange when it ends with an answer.
Guide: packages/core/README.md, API surface, `RunOptions.conversation` and `ConversationStore`.
"""

import json
from collections.abc import AsyncIterable, AsyncIterator, Sequence
from typing import Literal

from lugos.core import (
    AbortController,
    AbortSignal,
    Agent,
    AgentEvent,
    Approvals,
    Approved,
    AssistantMessage,
    Budget,
    Conversation,
    ConversationExchange,
    ConversationStore,
    FinishPart,
    FinishReason,
    Invalid,
    Issue,
    JsonValue,
    LugosConfigError,
    Message,
    ModelRequest,
    ModelStreamPart,
    OutputSchema,
    ReportedUsage,
    RunFailed,
    RunFinished,
    RunStarted,
    SerializableError,
    SystemMessage,
    TextDeltaPart,
    TextPart,
    Tool,
    ToolCall,
    UserMessage,
    Valid,
    define_agent,
    run_state_from_json,
    run_state_to_json,
)
from lugos.testing import OfflineAsyncTestCase


class ScriptedModel:
    """A scripted model: model call n streams turn n and keeps the request it received."""

    id = "test:scripted"

    def __init__(self, turns: Sequence[Sequence[ModelStreamPart]]) -> None:
        """Keep the script."""
        self.requests: list[ModelRequest] = []
        self._turns = turns

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Stream the next turn of the script."""
        self.requests.append(request)
        if len(self.requests) > len(self._turns):
            raise RuntimeError(f"no scripted turn for model call {len(self.requests)}")
        for part in self._turns[len(self.requests) - 1]:
            yield part


def say(text: str) -> list[ModelStreamPart]:
    """Return a text reply."""
    return [
        TextDeltaPart(delta=text),
        FinishPart(
            finish_reason=FinishReason(unified="stop"),
            usage=ReportedUsage(input_tokens=10, output_tokens=5),
        ),
    ]


class MemoryStore:
    """An in-memory store: one append per run id, the last `last` exchanges in append order."""

    def __init__(self, fail: Literal["load", "append"] | None = None) -> None:
        """Start empty; `fail` makes a method raise."""
        self.conversations: dict[str, list[ConversationExchange]] = {}
        self.loads: list[tuple[str, int]] = []
        self._fail = fail

    async def load(self, conversation_id: str, last: int) -> Sequence[ConversationExchange]:
        """Return the last `last` exchanges."""
        self.loads.append((conversation_id, last))
        if self._fail == "load":
            raise RuntimeError("the database is down")
        return self.conversations.get(conversation_id, [])[-last:]

    async def append(self, conversation_id: str, exchange: ConversationExchange) -> None:
        """Append an exchange, unless the conversation holds its run already."""
        if self._fail == "append":
            raise RuntimeError("the database is down")
        held = self.conversations.get(conversation_id, [])
        if any(each.run_id == exchange.run_id for each in held):
            return
        self.conversations[conversation_id] = [*held, exchange]


def text(role: Literal["user", "assistant"], value: str) -> Message:
    """Return a message holding one text part."""
    part = TextPart(text=value)
    return UserMessage(content=(part,)) if role == "user" else AssistantMessage(content=(part,))


async def events_of(run: AsyncIterable[AgentEvent]) -> list[AgentEvent]:
    """Return every event of a run."""
    return [event async for event in run]


class ContinueAConversationTest(OfflineAsyncTestCase):
    """Continue a conversation."""

    async def test_a_chat_in_a_conversation_store(self) -> None:
        """given a chat kept in a conversation store, when runs continue it, then each request
        holds the system message, the stored exchanges and the new input (the last 10, or
        `last`), only answers are stored, as the JSON the model sent, a store that rejects ends
        the run with conversation_failed, and a mistake throws LugosConfigError before any store
        call
        """
        # A second run of the same conversation sends the first exchange before its input;
        # without `last`, a run loads the last 10 exchanges.
        with self.subTest("a second run sends the first exchange"):
            # MemoryStore has the methods of the ConversationStore protocol.
            store: ConversationStore = MemoryStore()
            model = ScriptedModel([say("Hello Ada."), say("You are Ada.")])
            chat = define_agent(
                name="chat", instructions="Be brief.", model=model, budget=Budget(max_steps=1)
            )
            conversation = Conversation(store=store, id="conv-1")

            first = await events_of(chat.run("I am Ada.", conversation=conversation))
            await chat.run("Who am I?", conversation=conversation).result

            self.assertEqual(
                model.requests[1].messages,
                (
                    SystemMessage(content="Be brief."),
                    text("user", "I am Ada."),
                    text("assistant", "Hello Ada."),
                    text("user", "Who am I?"),
                ),
            )
            run_id = first[0].run_id if isinstance(first[0], RunStarted) else ""
            self.assertEqual(
                store.conversations["conv-1"][0],
                ConversationExchange(run_id=run_id, input="I am Ada.", output="Hello Ada."),
            )
            self.assertEqual(len(store.conversations["conv-1"]), 2)
            # Without `last`, a run loads the last 10 exchanges.
            self.assertEqual(store.loads, [("conv-1", 10), ("conv-1", 10)])

        # With `last=2`, only the last two exchanges are sent; an output that is not a string
        # goes back as its JSON text.
        with self.subTest("last"):
            store = MemoryStore()
            store.conversations["conv-2"] = [
                ConversationExchange(run_id="r1", input="Q1", output="A1"),
                ConversationExchange(run_id="r2", input="Q2", output="A2"),
                ConversationExchange(
                    run_id="r3", input="Card?", output={"title": "Ada", "year": 1843}
                ),
            ]
            model = ScriptedModel([say("Noted.")])
            chat = define_agent(name="chat", model=model, budget=Budget(max_steps=1))

            await chat.run(
                "Next?", conversation=Conversation(store=store, id="conv-2", last=2)
            ).result

            self.assertEqual(
                model.requests[0].messages,
                (
                    text("user", "Q2"),
                    text("assistant", "A2"),
                    text("user", "Card?"),
                    text("assistant", '{"title":"Ada","year":1843}'),
                    text("user", "Next?"),
                ),
            )

        # With an output schema that transforms the answer, the store holds the JSON the model
        # sent. A Python output is JSON data, so the transform gives the date's text, not a Date.
        with self.subTest("a transformed output"):

            def as_date(value: JsonValue) -> Valid[JsonValue] | Invalid:
                if isinstance(value, dict) and isinstance(value.get("at"), str):
                    return Valid(value=value["at"])
                return Invalid(issues=(Issue(message="not a date"),))

            store = MemoryStore()
            planner = define_agent(
                name="planner",
                model=ScriptedModel([say('{"at":"2026-12-24T19:00:00.000Z"}')]),
                output=OutputSchema(schema={"type": "object"}, validate=as_date),
                budget=Budget(max_steps=1),
            )

            result = await planner.run(
                "When is dinner?", conversation=Conversation(store=store, id="conv-3")
            ).result

            self.assertEqual(result.output, "2026-12-24T19:00:00.000Z")
            self.assertEqual(
                store.conversations["conv-3"][0].output, {"at": "2026-12-24T19:00:00.000Z"}
            )

        # Runs that do not end with an answer append nothing: only an answer becomes history.
        with self.subTest("only answers are stored"):
            store = MemoryStore()

            def chatter(turns: Sequence[Sequence[ModelStreamPart]]) -> Agent:
                return define_agent(
                    name="chat",
                    model=ScriptedModel(turns),
                    budget=Budget(max_steps=1, max_input_tokens=1000),
                )

            leave = AbortController()
            leave.abort()
            conversation = Conversation(store=store, id="conv-4")

            await chatter([]).run("fails", conversation=conversation).result
            await (
                chatter([say("never")])
                .run("aborted", conversation=conversation, signal=leave.signal)
                .result
            )
            await chatter([say("never")]).run("x" * 2000, conversation=conversation).result

            self.assertNotIn("conv-4", store.conversations)

        # A store that rejects its load or its append ends the run with run.error
        # conversation_failed: the answer counts only once it is stored.
        with self.subTest("a store that rejects"):
            failed_load = ScriptedModel([say("never sent")])
            loading = await events_of(
                define_agent(name="chat", model=failed_load, budget=Budget(max_steps=1)).run(
                    "Q", conversation=Conversation(store=MemoryStore(fail="load"), id="conv-5")
                )
            )
            self.assertEqual(
                loading[-1],
                RunFailed(
                    error=SerializableError(
                        name="LugosError",
                        message="the database is down",
                        code="conversation_failed",
                    )
                ),
            )
            self.assertEqual(len(failed_load.requests), 0)

            appending = await events_of(
                define_agent(
                    name="chat", model=ScriptedModel([say("Lost.")]), budget=Budget(max_steps=1)
                ).run("Q", conversation=Conversation(store=MemoryStore(fail="append"), id="conv-5"))
            )
            last = appending[-1]
            assert isinstance(last, RunFailed)
            self.assertEqual(last.error.code, "conversation_failed")
            self.assertFalse(any(isinstance(event, RunFinished) for event in appending))

        # Mistakes throw LugosConfigError before any store call.
        with self.subTest("mistakes"):
            store = MemoryStore()
            ask = Tool[object](
                name="ask",
                description="Ask the user.",
                input_schema={"type": "object"},
                effect="read",
                needs_approval=True,
                execute=lambda _input, _ctx: "asked",
            )
            model = ScriptedModel(
                [
                    [
                        ToolCall(call_id="c1", name="ask", input="{}"),
                        FinishPart(
                            finish_reason=FinishReason(unified="tool-calls"),
                            usage=ReportedUsage(input_tokens=1, output_tokens=1),
                        ),
                    ]
                ]
            )
            chat = define_agent(name="chat", model=model, tools=[ask], budget=Budget(max_steps=2))

            with self.assertRaises(LugosConfigError):
                chat.run("Q", conversation=Conversation(store=store))
            with self.assertRaises(LugosConfigError):
                chat.run("Q", conversation=Conversation(store=store, id=""))
            for last in [0, -1]:
                with self.assertRaises(LugosConfigError):
                    chat.run("Q", conversation=Conversation(store=store, id="conv-6", last=last))
            self.assertEqual(store.loads, [])

            paused = await chat.run("Q", conversation=Conversation(store=store, id="conv-6")).result
            assert paused.state is not None
            resume = run_state_from_json(json.loads(json.dumps(run_state_to_json(paused.state))))
            approvals: Approvals = {resume.approvals[0].request_id: Approved()}
            with self.assertRaises(LugosConfigError):
                chat.run(
                    resume=resume,
                    approvals=approvals,
                    conversation=Conversation(store=store, id="conv-7"),
                )

# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/acceptance/history-budget.test.ts
"""A loaded conversation history counts toward max_input_tokens (P9; review of 11 Dec)."""

from lugos.core import (
    AgentEvent,
    AssistantMessage,
    Budget,
    Conversation,
    ConversationExchange,
    Message,
    ModelRequest,
    RunFinished,
    RunStarted,
    TextPart,
    UserMessage,
    define_agent,
    request_byte_length,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.conversation_store import ConversationStoreDouble
from ..support.scripted_model import FixedClock, ScriptedModel, SequentialIds, collect, text_turn


def text(role: str, value: str) -> Message:
    """Return a message holding one text part."""
    part = TextPart(text=value)
    return UserMessage(content=(part,)) if role == "user" else AssistantMessage(content=(part,))


class HistoryBudgetTest(OfflineAsyncTestCase):
    """History and the input budget."""

    async def test_history_counts_toward_the_input_bound(self) -> None:
        """FR-B2: given a conversation whose loaded history makes the request exceed
        maxInputTokens while the new input alone fits, when the step starts, then the history
        counts: maxInputTokens equal to requestByteLength of the request with its history calls
        the model, and one below ends the run with budget without calling the model
        """
        exchange = ConversationExchange(run_id="r0", input="Remember this.", output="x" * 500)
        messages = (
            text("user", "Remember this."),
            text("assistant", "x" * 500),
            text("user", "Go"),
        )
        with_history = request_byte_length(ModelRequest(messages=messages))
        alone = request_byte_length(ModelRequest(messages=(text("user", "Go"),)))
        self.assertLess(alone, with_history - 500)

        async def run(max_input_tokens: int) -> tuple[ScriptedModel, list[AgentEvent]]:
            store = ConversationStoreDouble()
            store.exchanges["c1"] = [exchange]
            model = ScriptedModel([text_turn(["ok"], 10, 1)])
            budget = Budget(max_steps=1, max_input_tokens=max_input_tokens)
            agent = define_agent(
                name="a", model=model, budget=budget, clock=FixedClock(), ids=SequentialIds()
            )
            conversation = Conversation(store=store, id="c1")
            return model, await collect(agent.run("Go", conversation=conversation))

        model, events = await run(with_history)
        self.assertEqual([request.messages for request in model.requests], [messages])
        self.assertEqual(events[-1], RunFinished(stop_reason="end", output="ok"))

        model, events = await run(with_history - 1)
        self.assertEqual(len(model.requests), 0)
        self.assertEqual(
            events,
            [
                RunStarted(run_id="id-1", agent="a", model="test:scripted"),
                RunFinished(stop_reason="budget"),
            ],
        )

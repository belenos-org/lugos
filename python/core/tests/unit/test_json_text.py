# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""`request_byte_length` counts the bytes of the reference's `JSON.stringify` text.

The expected lengths were computed by the reference's `requestByteLength` in its runtime (Bun),
and the expected text by its `JSON.stringify`, not by the code under test.
"""

from lugos.core import (
    AssistantMessage,
    Budget,
    Conversation,
    ConversationExchange,
    JsonValue,
    ModelRequest,
    TextPart,
    ToolMessage,
    ToolResult,
    UserMessage,
    define_agent,
    request_byte_length,
)
from lugos.testing import OfflineAsyncTestCase, OfflineTestCase

from ..support.conversation_store import ConversationStoreDouble
from ..support.scripted_model import ScriptedModel, text_turn


class JsonTextTest(OfflineTestCase):
    """The JSON text that byte lengths count."""

    def test_numbers(self) -> None:
        """Given a tool output holding an integral float, a large float, an exponent and an
        integer past 2**53, when the request's byte length is counted, then it is the length of
        the reference's text: 1, 10000000000000000, 1e-7 and 1152921504606847000
        """
        output: JsonValue = {"n": 1.0, "big": 1e16, "small": 1e-7, "i": 2**60}
        result = ToolResult(call_id="c1", name="f", kind="value", output=output)
        request = ModelRequest(messages=(ToolMessage(content=(result,)),))
        self.assertEqual(request_byte_length(request), 247)

    def test_lone_surrogate(self) -> None:
        """Given a user text holding a lone surrogate, when the request's byte length is counted,
        then the surrogate counts as its six-character escape
        """
        request = ModelRequest(messages=(UserMessage(content=(TextPart(text="x\udc00"),)),))
        self.assertEqual(request_byte_length(request), 139)


class HistoryTextTest(OfflineAsyncTestCase):
    """The JSON text of a stored output placed in a conversation's history."""

    async def test_array_index_keys(self) -> None:
        """Given a conversation whose stored output is an object with array-index keys after
        another key, when the next run of the conversation starts, then the assistant message of
        its history holds the output's JSON.stringify text, index keys first in ascending order
        """
        store = ConversationStoreDouble()
        output: JsonValue = {"b": 1, "10": 2, "2": 3, "a": [{"1": 0, "0": 1}]}
        store.exchanges["c1"] = [ConversationExchange(run_id="r0", input="Q0", output=output)]
        model = ScriptedModel([text_turn(["O1"])])
        agent = define_agent(name="chat", model=model, budget=Budget(max_steps=1))
        await agent.run("Q1", conversation=Conversation(store=store, id="c1")).result
        text = '{"2":3,"10":2,"b":1,"a":[{"0":1,"1":0}]}'
        self.assertEqual(
            model.requests[0].messages[1], AssistantMessage(content=(TextPart(text=text),))
        )

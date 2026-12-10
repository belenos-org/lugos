# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""A run from parts, and a conversation that keeps them (M21, ADR 0026 §1)."""

from lugos.core import (
    AssistantMessage,
    Budget,
    ContentPart,
    Conversation,
    ConversationExchange,
    FilePart,
    ImagePart,
    SystemMessage,
    TextPart,
    UserMessage,
    define_agent,
    message_to_json,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.conversation_store import ConversationStoreDouble
from ..support.media import PNG
from ..support.scripted_model import FixedClock, ScriptedModel, SequentialIds, text_turn


class MediaRunTest(OfflineAsyncTestCase):
    """A run input of parts reaches the model as it is, and a conversation keeps it."""

    async def test_parts_reach_the_model(self) -> None:
        """FR-PMD2: given one string, the parts [text, image png data, image webp url, file pdf
        data with filename, file pdf url] and a conversation whose first run's input holds an
        image, when run(input) runs with a scripted model, then the string gives the same user
        message as before M21, the parts reach the model request unchanged and in order, the run
        ends end, and the second run's request holds the first input's parts before its own
        """
        model = ScriptedModel([text_turn(["ok"]), text_turn(["ok"])])
        agent = define_agent(
            name="a",
            instructions="Describe.",
            model=model,
            budget=Budget(max_steps=1),
            clock=FixedClock(),
            ids=SequentialIds(),
        )
        self.assertEqual((await agent.run("Hello").result).stop_reason, "end")
        self.assertEqual(
            model.requests[0].messages,
            (
                SystemMessage(content="Describe."),
                UserMessage(content=(TextPart(text="Hello"),)),
            ),
        )
        parts: list[ContentPart] = [
            TextPart(text="What do these show?"),
            PNG,
            ImagePart(media_type="image/webp", url="https://example.test/a.webp"),
            FilePart(media_type="application/pdf", filename="report.pdf", data="JVBERi0xLjQK"),
            FilePart(media_type="application/pdf", url="https://example.test/report.pdf"),
        ]
        self.assertEqual((await agent.run(parts).result).stop_reason, "end")
        self.assertEqual(
            model.requests[1].messages,
            (SystemMessage(content="Describe."), UserMessage(content=tuple(parts))),
        )
        self.assertEqual(
            message_to_json(model.requests[1].messages[1]),
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": "What do these show?"},
                    {"type": "image", "mediaType": "image/png", "data": PNG.data},
                    {
                        "type": "image",
                        "mediaType": "image/webp",
                        "url": "https://example.test/a.webp",
                    },
                    {
                        "type": "file",
                        "mediaType": "application/pdf",
                        "filename": "report.pdf",
                        "data": "JVBERi0xLjQK",
                    },
                    {
                        "type": "file",
                        "mediaType": "application/pdf",
                        "url": "https://example.test/report.pdf",
                    },
                ],
            },
        )

        store = ConversationStoreDouble()
        chat = ScriptedModel([text_turn(["A chart."]), text_turn(["Rising."])])
        talker = define_agent(
            name="a",
            instructions="Describe.",
            model=chat,
            budget=Budget(max_steps=1),
            clock=FixedClock(),
            ids=SequentialIds(),
        )
        first: list[ContentPart] = [TextPart(text="What is this?"), PNG]
        await talker.run(first, conversation=Conversation(store=store, id="c1")).result
        second = talker.run("Which trend?", conversation=Conversation(store=store, id="c1"))
        ended = await second.result
        self.assertEqual(ended.stop_reason, "end")
        self.assertEqual(
            chat.requests[1].messages,
            (
                SystemMessage(content="Describe."),
                UserMessage(content=tuple(first)),
                AssistantMessage(content=(TextPart(text="A chart."),)),
                UserMessage(content=(TextPart(text="Which trend?"),)),
            ),
        )
        self.assertEqual(
            store.exchanges["c1"],
            [
                ConversationExchange(run_id="id-1", input=tuple(first), output="A chart."),
                ConversationExchange(run_id="id-3", input="Which trend?", output="Rising."),
            ],
        )

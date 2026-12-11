# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
# It ports packages/context/test/acceptance/media-compaction.test.ts once the pin moves
# (ADR 0026 §7).
"""Compaction of media messages (M20, ADR 0025 §9).

The trigger's request bytes count each media part as `media_tokens` plus its JSON bytes without
its data, as the core's input bound does.
"""

import json
from collections.abc import Awaitable, Callable, Sequence

from lugos.context import CompactionView, Summary, compaction
from lugos.core import (
    MEDIA_TOKENS,
    Budget,
    FilePart,
    FinishPart,
    FinishReason,
    ImagePart,
    JsonValue,
    Message,
    Middleware,
    ModelStreamPart,
    PrepareContext,
    TextDeltaPart,
    TextPart,
    Tool,
    ToolCall,
    ToolContext,
    UserMessage,
    define_agent,
    json_text,
    message_to_json,
)
from lugos.testing import OfflineAsyncTestCase, fake_model


def _json(messages: Sequence[Message]) -> list[JsonValue]:
    return [message_to_json(message) for message in messages]


def bound(messages: Sequence[JsonValue], tools: JsonValue, media_tokens: int) -> int:
    """Return the bound of ADR 0025 §9 for messages and tools: bytes without `data`, plus media."""
    media = 0

    def bare(value: JsonValue) -> JsonValue:
        nonlocal media
        if isinstance(value, list):
            return [bare(each) for each in value]
        if not isinstance(value, dict):
            return value
        media += ("data" in value) + ("url" in value)
        return {key: bare(each) for key, each in value.items() if key != "data"}

    text = json_text(bare({"messages": list(messages), "tools": tools}))
    return len(text.encode("utf-8")) + media * media_tokens


def compacting(
    trigger: Callable[[CompactionView], bool],
    summarize: Callable[[tuple[Message, ...], PrepareContext], Awaitable[Summary]],
    media_tokens: int | None,
    keep_steps: int = 1,
    chunk_steps: int = 1,
) -> Middleware:
    """Return a compaction with a fresh memo, given `media_tokens` only when it is not None."""
    if media_tokens is None:
        return compaction(
            trigger=trigger,
            summarize=summarize,
            keep_steps=keep_steps,
            chunk_steps=chunk_steps,
            memo={},
        )
    return compaction(
        trigger=trigger,
        summarize=summarize,
        keep_steps=keep_steps,
        chunk_steps=chunk_steps,
        memo={},
        media_tokens=media_tokens,
    )


class CompactionOfMediaMessagesTest(OfflineAsyncTestCase):
    """Compaction over media messages."""

    async def test_compaction_of_media_messages(self) -> None:
        """FR-MED12: given a compaction whose head holds an image and a PDF by URL, with the
        default mediaTokens and then 500, when a run is compacted, then summarize receives the
        head with its media parts, and the trigger's requestBytes counts each media part as
        mediaTokens (default MEDIA_TOKENS) plus the JSON bytes without its data, a URL part's own
        bytes counting, never the base64 length
        """
        data = "AAAA" * 7_500
        parts = (
            TextPart(text="Find the record in this scan."),
            ImagePart(media_type="image/png", data=data),
            FilePart(media_type="application/pdf", url="https://files.example.test/order.pdf"),
        )

        def lookup(input: object, _ctx: ToolContext) -> object:
            return f"record {json.dumps(input, separators=(',', ':'))}"

        async def compacted(
            media_tokens: int | None,
        ) -> tuple[list[tuple[list[JsonValue], int]], list[tuple[Message, ...]], JsonValue]:
            views: list[tuple[list[JsonValue], int]] = []
            heads: list[tuple[Message, ...]] = []

            def trigger(view: CompactionView) -> bool:
                views.append((_json(view.messages), view.request_bytes))
                return True

            async def summarize(head: tuple[Message, ...], _ctx: PrepareContext) -> Summary:
                heads.append(head)
                return Summary(text=f"summary {len(heads)}")

            model = fake_model([_step(1), _step(2), _step(3), _ANSWER])
            agent = define_agent(
                name="researcher",
                instructions="Find the record.",
                model=model,
                tools=[
                    Tool[object](
                        name="lookup",
                        description="Looks up a record.",
                        input_schema={"type": "object"},
                        effect="read",
                        execute=lookup,
                    )
                ],
                budget=Budget(max_steps=4),
                middleware=[compacting(trigger, summarize, media_tokens)],
            )
            result = await agent.run(parts).result
            self.assertEqual(result.stop_reason, "end")
            tools: JsonValue = [
                {"name": s.name, "description": s.description, "inputSchema": s.input_schema}
                for s in model.requests[0].tools
            ]
            return views, heads, tools

        views, heads, tools = await compacted(None)
        self.assertEqual(heads[0][0], UserMessage(content=parts))
        self.assertGreater(len(views), 1)
        for messages, request_bytes in views:
            self.assertEqual(request_bytes, bound(messages, tools, MEDIA_TOKENS))
            self.assertLess(request_bytes, len(data))

        small, _, small_tools = await compacted(500)
        first_messages, first_bytes = small[0]
        self.assertEqual(first_bytes, bound(first_messages, small_tools, 500))
        self.assertEqual(views[0][1] - first_bytes, 2 * (MEDIA_TOKENS - 500))


def _step(n: int) -> list[ModelStreamPart]:
    return [
        ToolCall(call_id=f"c{n}", name="lookup", input=json_text({"n": n})),
        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
    ]


_ANSWER: list[ModelStreamPart] = [
    TextDeltaPart(delta="Found it."),
    FinishPart(finish_reason=FinishReason(unified="stop")),
]

# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
# It ports packages/context/test/usage/compact-a-run-that-holds-images.test.ts once the pin moves
# (ADR 0026 §7).
"""Task: compact a run whose input holds an image.

The trigger's `request_bytes` counts each image or file part as `media_tokens`, as the run's budget
does, not as its base64 size: give compaction the agent's own `budget.media_tokens`. Your
summarizer receives the head with its images, which survive only through the text it writes.
Guide: docs/guides/context.md, "The steps".
"""

import json

from lugos.context import CompactionView, Summary, compaction
from lugos.core import (
    Budget,
    FinishPart,
    FinishReason,
    ImagePart,
    Message,
    ModelStreamPart,
    PrepareContext,
    TextDeltaPart,
    TextPart,
    Tool,
    ToolCall,
    ToolContext,
    UserMessage,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model


def search_turn(n: int) -> list[ModelStreamPart]:
    """Return a model turn that calls the search tool for page `n`."""
    return [
        ToolCall(call_id=f"c{n}", name="search", input=json.dumps({"page": n})),
        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
    ]


DONE: list[ModelStreamPart] = [
    TextDeltaPart(delta="The chart shows growth."),
    FinishPart(finish_reason=FinishReason(unified="stop")),
]
# A scanned chart, inline: 40,000 base64 characters.
CHART = ImagePart(media_type="image/png", data="AAAA" * 10_000)


def search(page: object, _ctx: ToolContext) -> object:
    """Return one page: the search tool."""
    return f"page {json.dumps(page)}"


class CompactARunThatHoldsImagesTest(OfflineAsyncTestCase):
    """Compact a run that holds images."""

    async def test_compaction_counts_media_tokens(self) -> None:
        """given a run whose input holds a large image, a budget whose mediaTokens is 1,000 and a
        compaction given the same mediaTokens, when the run is made, then the trigger's
        requestBytes counts the image as 1,000, far below its base64 size, and the summarizer
        receives the head with the image
        """
        media_tokens = 1_000  # the same estimate as the budget's, so both count alike
        sizes: list[int] = []
        heads: list[tuple[Message, ...]] = []

        def trigger(view: CompactionView) -> bool:
            sizes.append(view.request_bytes)
            return view.request_bytes > 1_000

        # Your summarizer: describe the images in the text, or they are gone from the request.
        async def summarize(head: tuple[Message, ...], _ctx: PrepareContext) -> Summary:
            heads.append(head)
            return Summary(text="The user sent a chart of sales by month.")

        agent = define_agent(
            name="analyst",
            instructions="Describe the chart.",
            model=fake_model([search_turn(1), search_turn(2), DONE]),
            tools=[
                Tool[object](
                    name="search",
                    description="Searches one page.",
                    input_schema={"type": "object"},
                    effect="read",
                    execute=search,
                )
            ],
            budget=Budget(max_steps=4, max_input_tokens=20_000, media_tokens=media_tokens),
            middleware=[
                compaction(
                    trigger=trigger,
                    summarize=summarize,
                    keep_steps=1,
                    chunk_steps=1,
                    memo={},
                    media_tokens=media_tokens,
                )
            ],
        )
        question = (TextPart(text="What does it show?"), CHART)

        result = await agent.run(question).result

        self.assertEqual(result.stop_reason, "end")
        self.assertGreater(sizes[0], media_tokens)
        self.assertLess(sizes[0], media_tokens + 1_000)
        self.assertEqual(heads[0][0], UserMessage(content=question))

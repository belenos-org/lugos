# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Task: compact a run whose input holds an image, counting the image as your budget does.

The trigger's `request_bytes` counts each image or file part as `media_tokens` instead of its
base64 data; give compaction the same `media_tokens` as the run's budget, and the summarizer
receives the head with its image. Guide: docs/guides/context.md, "The steps".
"""

from lugos.context import CompactionView, Summary, compaction
from lugos.core import (
    Budget,
    FinishPart,
    FinishReason,
    ImagePart,
    Message,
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

PNG = ImagePart(
    media_type="image/png",
    data="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
)


def lookup(_input: object, _ctx: ToolContext) -> object:
    """Return a record: the lookup tool."""
    return "record 7: paid"


class CountImagesWhenYouCompactTest(OfflineAsyncTestCase):
    """Count images when you compact."""

    async def test_compaction_with_media_tokens(self) -> None:
        """given a run whose input holds an image, a budget and a compaction with the same
        media_tokens, when the run is compacted, then the trigger counts the image as media_tokens
        and the summarizer receives the head with its image
        """
        media_tokens = 1_500
        sizes: list[int] = []
        heads: list[tuple[Message, ...]] = []

        def trigger(view: CompactionView) -> bool:
            sizes.append(view.request_bytes)
            return len(view.messages) > 3

        async def summarize(head: tuple[Message, ...], _ctx: PrepareContext) -> Summary:
            heads.append(head)
            return Summary(text="The user sent a scan; record 7 is paid.")

        model = fake_model(
            [
                [
                    ToolCall(call_id="c1", name="lookup", input="{}"),
                    FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                ],
                [
                    ToolCall(call_id="c2", name="lookup", input="{}"),
                    FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                ],
                [
                    TextDeltaPart(delta="Record 7 is paid."),
                    FinishPart(finish_reason=FinishReason(unified="stop")),
                ],
            ]
        )
        agent = define_agent(
            name="clerk",
            instructions="Check the record in the scan.",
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
            budget=Budget(max_steps=3, max_input_tokens=50_000, media_tokens=media_tokens),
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
        question = (TextPart(text="Is the record in this scan paid?"), PNG)

        result = await agent.run(question).result

        self.assertEqual(result.output, "Record 7 is paid.")
        # The image counts 1,500, far more than its base64 bytes.
        self.assertGreater(sizes[0], media_tokens)
        self.assertEqual(heads[0][0], UserMessage(content=question))

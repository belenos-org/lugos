# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/context/test/usage/keep-a-long-run-inside-the-context-window.test.ts
"""Task: keep a long run inside the model's context window.

The run's oldest steps are replaced with a summary that your own summarizer writes, without
changing the run's transcript. Guide: docs/guides/context.md, "The steps" and "Failure cases".
"""

import json

from lugos.context import CompactionMemo, CompactionView, Summary, compaction
from lugos.core import (
    AssistantMessage,
    Budget,
    FinishPart,
    FinishReason,
    LugosConfigError,
    Message,
    ModelStreamPart,
    PrepareContext,
    ReportedUsage,
    SystemMessage,
    TextDeltaPart,
    TextPart,
    Tool,
    ToolCall,
    ToolContext,
    Usage,
    UserMessage,
    define_agent,
    json_text,
)
from lugos.testing import OfflineAsyncTestCase, OfflineTestCase, fake_model


def search(n: int) -> list[ModelStreamPart]:
    """Return a step that searches page `n`."""
    return [
        ToolCall(call_id=f"c{n}", name="search", input=json_text({"page": n})),
        FinishPart(
            finish_reason=FinishReason(unified="tool-calls"),
            usage=ReportedUsage(input_tokens=100, output_tokens=5),
        ),
    ]


DONE: list[ModelStreamPart] = [
    TextDeltaPart(delta="The report is ready."),
    FinishPart(
        finish_reason=FinishReason(unified="stop"),
        usage=ReportedUsage(input_tokens=100, output_tokens=5),
    ),
]


def read_page(input: object, _ctx: ToolContext) -> object:
    """Return a long page of text: the search tool."""
    return f"page {json.dumps(input, separators=(',', ':'))}: {'text ' * 50}"


class KeepALongRunInsideTheContextWindowTest(OfflineAsyncTestCase):
    """Keep a long run inside the context window."""

    async def test_compaction(self) -> None:
        """given compaction with a size trigger, keepSteps 2, chunkSteps 2, your summarizer and a
        Map memo, when a run of six steps is made, then later model calls send [system, summary,
        last steps], and the summarizer’s usage reaches onUsage, not the run
        """  # noqa: RUF002 (the reference title's characters, verbatim)
        model = fake_model([search(1), search(2), search(3), search(4), search(5), DONE])
        summarized: list[tuple[Message, ...]] = []
        spent: list[ReportedUsage] = []

        # Your summarizer: in production, a model call of your own, its user message the head.
        async def summarize(head: tuple[Message, ...], _ctx: PrepareContext) -> Summary:
            summarized.append(head)
            steps = sum(1 for message in head if isinstance(message, AssistantMessage))
            return Summary(
                text=f"Pages 1 to {steps} searched.",
                usage=ReportedUsage(input_tokens=400, output_tokens=30),
            )

        # A monotone trigger: the transcript only grows, so once true it stays true.
        def trigger(view: CompactionView) -> bool:
            return view.request_bytes > 1_000

        # Any object with `get` and `set` is a memo; a dict is one too.
        class Memo(CompactionMemo):
            def __init__(self) -> None:
                self.entries: dict[str, str] = {}

            def get(self, key: str) -> str | None:
                return self.entries.get(key)

            def set(self, key: str, text: str) -> None:
                self.entries[key] = text

        agent = define_agent(
            name="researcher",
            instructions="Write the report.",
            model=model,
            tools=[
                Tool[object](
                    name="search",
                    description="Searches one page.",
                    input_schema={"type": "object"},
                    effect="read",
                    execute=read_page,
                )
            ],
            middleware=[
                compaction(
                    trigger=trigger,
                    summarize=summarize,
                    keep_steps=2,
                    chunk_steps=2,
                    memo=Memo(),
                    on_usage=lambda usage, _ctx: spent.append(usage),
                )
            ],
            budget=Budget(max_steps=6),
        )

        result = await agent.run("Search pages until the report is ready.").result

        self.assertEqual(result.output, "The report is ready.")
        last = model.requests[-1].messages
        self.assertEqual(last[0], SystemMessage(content="Write the report."))
        self.assertEqual(last[1], UserMessage(content=(TextPart(text="Pages 1 to 2 searched."),)))
        # At least the last two steps are sent verbatim: the cut moves by whole chunks of two steps.
        self.assertEqual(sum(1 for m in last[2:] if isinstance(m, AssistantMessage)), 3)
        # The summarizer ran once per move of the cut, and its usage is yours to count.
        self.assertGreater(len(summarized), 0)
        self.assertEqual(len(spent), len(summarized))
        # The run's usage holds the six model calls only.
        self.assertEqual(result.usage, Usage(input_tokens=600, output_tokens=30))


class InvalidCompactionTest(OfflineTestCase):
    """An invalid compaction."""

    def test_keep_steps_zero(self) -> None:
        """given keepSteps 0, when compaction is built, then it throws LugosConfigError"""

        async def summarize(_head: tuple[Message, ...], _ctx: PrepareContext) -> Summary:
            return Summary(text="")

        with self.assertRaises(LugosConfigError):
            compaction(
                trigger=lambda _view: True,
                summarize=summarize,
                keep_steps=0,
                chunk_steps=1,
                memo={},
            )

# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""What the reference allows that its tests do not exercise.

A memo whose `get` and `set` are async, a `select` that returns an awaitable, and a tool call's
input that Python's `json` reads but `JSON.parse` refuses.
"""

from collections.abc import Sequence

from lugos.context import Summary, compaction, redact_messages, tool_selection
from lugos.core import (
    AbortController,
    AssistantMessage,
    Message,
    Middleware,
    PrepareContext,
    PreparedRequest,
    SystemMessage,
    TextPart,
    ToolCall,
    ToolSpec,
    Usage,
    UserMessage,
)
from lugos.testing import OfflineAsyncTestCase


def context(messages: tuple[Message, ...]) -> PrepareContext:
    """Return the hook context of step 1 of a run."""
    return PrepareContext(
        run_id="run-1",
        step=1,
        messages=messages,
        usage=Usage(input_tokens=0, output_tokens=0),
        context=None,
        signal=AbortController().signal,
    )


async def prepared(
    middleware: Middleware, ctx: PrepareContext, request: PreparedRequest
) -> PreparedRequest:
    """Run the middleware's `prepare_model` hook and settle its result."""
    hook = middleware.prepare_model
    assert hook is not None
    result = hook(ctx, request)
    return result if isinstance(result, PreparedRequest) else await result


class AwaitablesTest(OfflineAsyncTestCase):
    """Awaitable memos and selections."""

    async def test_async_memo(self) -> None:
        """An async memo is awaited: the first request summarises and stores, the second hits."""
        store: dict[str, str] = {}
        summaries: list[int] = []

        class AsyncMemo:
            async def get(self, key: str) -> str | None:
                return store.get(key)

            async def set(self, key: str, text: str) -> None:
                store[key] = text

        async def summarize(head: tuple[Message, ...], _ctx: PrepareContext) -> Summary:
            summaries.append(len(head))
            return Summary(text="summary")

        middleware = compaction(
            trigger=lambda _view: True,
            summarize=summarize,
            keep_steps=1,
            chunk_steps=1,
            memo=AsyncMemo(),
        )
        messages: tuple[Message, ...] = (
            SystemMessage(content="Be brief."),
            UserMessage(content=(TextPart(text="Go."),)),
            AssistantMessage(content=(TextPart(text="one"),)),
            AssistantMessage(content=(TextPart(text="two"),)),
        )
        request = PreparedRequest(messages=messages, tools=())
        first = await prepared(middleware, context(messages), request)
        second = await prepared(middleware, context(messages), request)
        self.assertEqual(summaries, [2])
        self.assertEqual(len(store), 1)
        self.assertEqual(first, second)
        self.assertEqual(first.messages[1], UserMessage(content=(TextPart(text="summary"),)))

    async def test_async_select(self) -> None:
        """A select that returns an awaitable is awaited."""

        async def select(_ctx: PrepareContext, _tools: Sequence[ToolSpec]) -> list[str]:
            return ["b"]

        tools = tuple(
            ToolSpec(name=name, description=name, input_schema={"type": "object"})
            for name in ("a", "b")
        )
        middleware = tool_selection(select=select)
        result = await prepared(middleware, context(()), PreparedRequest(messages=(), tools=tools))
        self.assertEqual([spec.name for spec in result.tools], ["b"])

    async def test_not_json_constants(self) -> None:
        """A tool call's input `NaN`, which JSON.parse refuses, is redacted as one text."""
        messages: list[Message] = [
            AssistantMessage(content=(ToolCall(call_id="c1", name="t", input="NaN"),))
        ]
        redacted = redact_messages(messages, lambda text, _where: f"<{text}>")
        self.assertEqual(
            redacted, [AssistantMessage(content=(ToolCall(call_id="c1", name="t", input="<NaN>"),))]
        )

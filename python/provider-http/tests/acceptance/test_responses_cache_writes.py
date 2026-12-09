# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/acceptance/responses-cache-writes.test.ts
"""Open Responses cache writes become `cache_write_input_tokens` (lugos-29d).

`usage.input_tokens_details.cache_write_tokens` of the terminal response is read. Every recorded
live-m7 count is 0, so the streams here are written by hand, with a count no constant could give.
"""

import json

from lugos.core import (
    AbortController,
    AbortSignal,
    FinishPart,
    FinishReason,
    JsonValue,
    ModelRequest,
    ModelStreamPart,
    ReportedUsage,
    TextPart,
    UserMessage,
)
from lugos.provider_http import http_provider
from lugos.testing import OfflineAsyncTestCase

from ..support.cassettes import BASE_URL, Answering, collect


def stream_with(usage: JsonValue) -> str:
    """Return a stream of one text delta, then `response.completed` with `usage`."""
    events: list[dict[str, JsonValue]] = [
        {
            "type": "response.output_text.delta",
            "item_id": "msg_1",
            "output_index": 0,
            "content_index": 0,
            "delta": "Hello.",
            "sequence_number": 0,
        },
        {
            "type": "response.completed",
            "response": {"id": "resp_1", "status": "completed", "output": [], "usage": usage},
            "sequence_number": 1,
        },
    ]
    return "".join(f"event: {event['type']}\ndata: {json.dumps(event)}\n\n" for event in events)


def key(_signal: AbortSignal) -> str:
    """Return the test key."""
    return "test-key"


async def finish_of(body: str) -> ModelStreamPart:
    """Return the last part the `responses('m')` model streams when every answer is `body`."""
    model = http_provider(base_url=BASE_URL, transport=Answering(200, body), api_key=key)
    request = ModelRequest(messages=(UserMessage(content=(TextPart(text="Say hello."),)),))
    return (await collect(model.responses("m").stream(request, AbortController().signal)))[-1]


class ResponsesCacheWritesTest(OfflineAsyncTestCase):
    """Open Responses cache writes."""

    async def test_cache_writes(self) -> None:
        """given an Open Responses stream whose terminal usage reports input_tokens_details {
        cached_tokens: 3, cache_write_tokens: 7 }, and one whose input_tokens_details has no
        cache_write_tokens, when each is streamed, then the first finish usage has
        cachedInputTokens 3 and cacheWriteInputTokens 7, and the second no cacheWriteInputTokens
        """
        written = await finish_of(
            stream_with(
                {
                    "input_tokens": 40,
                    "output_tokens": 5,
                    "total_tokens": 45,
                    "input_tokens_details": {"cached_tokens": 3, "cache_write_tokens": 7},
                    "output_tokens_details": {"reasoning_tokens": 2},
                }
            )
        )
        self.assertEqual(
            written,
            FinishPart(
                finish_reason=FinishReason(unified="stop", raw="completed"),
                usage=ReportedUsage(
                    input_tokens=40,
                    output_tokens=5,
                    cached_input_tokens=3,
                    cache_write_input_tokens=7,
                    reasoning_tokens=2,
                ),
            ),
        )
        absent = await finish_of(
            stream_with(
                {
                    "input_tokens": 40,
                    "output_tokens": 5,
                    "total_tokens": 45,
                    "input_tokens_details": {"cached_tokens": 3},
                    "output_tokens_details": {"reasoning_tokens": 2},
                }
            )
        )
        self.assertEqual(
            absent,
            FinishPart(
                finish_reason=FinishReason(unified="stop", raw="completed"),
                usage=ReportedUsage(
                    input_tokens=40, output_tokens=5, cached_input_tokens=3, reasoning_tokens=2
                ),
            ),
        )
        assert isinstance(absent, FinishPart) and absent.usage is not None
        self.assertIsNone(absent.usage.cache_write_input_tokens)

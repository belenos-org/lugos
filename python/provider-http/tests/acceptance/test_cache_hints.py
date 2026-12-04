# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/acceptance/cache-hints.test.ts
"""FR-CTX25: provider cache hints are `body` fields.

The recorded Messages session `live-m8/messages/cache` is replayed with the top-level
`cache_control`; a chat cassette written by this test's fixture code and the generated Open
Responses cassette `responses-prompt-cache-key` take `prompt_cache_key`.
"""

import json
import tempfile
from pathlib import Path

from lugos.core import (
    AbortController,
    FinishPart,
    JsonValue,
    ModelPort,
    ModelRequest,
    SystemMessage,
    TextPart,
    UserMessage,
)
from lugos.provider_http import http_provider
from lugos.testing import OfflineAsyncTestCase, record_replay

from ..support.cassettes import CASSETTES, Recording, cassettes, collect


def ask(system: str, text: str) -> ModelRequest:
    """Return a request with a system instruction and a user text."""
    return ModelRequest(
        messages=(SystemMessage(content=system), UserMessage(content=(TextPart(text=text),)))
    )


async def finish_of(model: ModelPort, request: ModelRequest) -> FinishPart | None:
    """Return the finish part of one model call, if any."""
    parts = await collect(model.stream(request, AbortController().signal))
    return next((part for part in parts if isinstance(part, FinishPart)), None)


def chat_cassette(directory: Path) -> Path:
    """Write the chat exchange of this fixture code (request, streamed reply) in `directory`."""

    def chunk(fields: dict[str, JsonValue]) -> str:
        return f"data: {json.dumps({'id': 'chatcmpl-1', **fields})}\n\n"

    request_body: JsonValue = {
        "model": "m",
        "messages": [
            {"role": "system", "content": "You are terse."},
            {"role": "user", "content": "Say hello."},
        ],
        "stream": True,
        "stream_options": {"include_usage": True},
        "prompt_cache_key": "tenant-42-support",
    }
    cassette: JsonValue = {
        "request": {
            "method": "POST",
            "url": "https://api.example.invalid/v1/chat/completions",
            "headers": {},
            "body": json.dumps(request_body),
        },
        "response": {
            "status": 200,
            "headers": {"content-type": "text/event-stream; charset=utf-8"},
            "body": "".join(
                [
                    chunk(
                        {
                            "choices": [
                                {"index": 0, "delta": {"content": "Hello."}, "finish_reason": None}
                            ]
                        }
                    ),
                    chunk({"choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]}),
                    chunk(
                        {
                            "choices": [],
                            "usage": {
                                "prompt_tokens": 20,
                                "completion_tokens": 2,
                                "prompt_tokens_details": {"cached_tokens": 16},
                            },
                        }
                    ),
                    "data: [DONE]\n\n",
                ]
            ),
        },
    }
    (directory / "001-post-v1-chat-completions.json").write_text(json.dumps(cassette), "utf-8")
    return directory


class CacheHintsTest(OfflineAsyncTestCase):
    """cache hints through body."""

    async def test_cache_hints(self) -> None:
        """FR-CTX25: given the recorded session live-m8/messages/cache replayed with body: {
        cache_control: { type: 'ephemeral' } }, and chat and Open Responses cassettes with body: {
        prompt_cache_key }, when each model call is made, then the Messages request body holds the
        top-level cache_control and the finish usage has cachedInputTokens, and the chat and Open
        Responses bodies hold prompt_cache_key
        """
        # The Messages API: the recorded session sent the same long system prompt twice.
        messages = cassettes("live-m8/messages/cache")
        model = http_provider(
            base_url="https://api.anthropic.com/v1",
            headers=lambda _signal: {"x-api-key": "replayed"},
            transport=messages,
        ).messages(
            "claude-opus-5-5", max_tokens=4096, body={"cache_control": {"type": "ephemeral"}}
        )
        # The recorded system prompt: about 6,000 tokens of stable prefix.
        repeated = "The reference text repeats so that the prefix can be cached. " * 500
        system = f"You are a terse assistant. Answer in one short sentence.\n{repeated}"
        question = ask(system, "What is the capital of France?")
        finishes = [await finish_of(model, question), await finish_of(model, question)]
        self.assertEqual(len(messages.sent), 2)
        for sent in messages.sent:
            assert isinstance(sent.body, dict)
            self.assertEqual(sent.body["cache_control"], {"type": "ephemeral"})
        for finish in finishes:
            assert finish is not None and finish.usage is not None
            self.assertEqual(finish.usage.cached_input_tokens, 9033)

        # Chat completions and Open Responses: a prompt cache key.
        body: dict[str, JsonValue] = {"prompt_cache_key": "tenant-42-support"}
        base_url = "https://api.example.invalid/v1"
        hello = ask("You are terse.", "Say hello.")
        with tempfile.TemporaryDirectory(prefix="lugos-cache-hints-") as directory:
            chat = Recording(record_replay(chat_cassette(Path(directory)), "replay"))
            chat_finish = await finish_of(
                http_provider(base_url=base_url, transport=chat).chat("m", body=body), hello
            )
        responses = Recording(record_replay(CASSETTES / "responses-prompt-cache-key", "replay"))
        responses_finish = await finish_of(
            http_provider(base_url=base_url, transport=responses).responses("m", body=body), hello
        )
        for sent in [*chat.sent, *responses.sent]:
            assert isinstance(sent.body, dict)
            self.assertEqual(sent.body["prompt_cache_key"], "tenant-42-support")
        self.assertEqual((len(chat.sent), len(responses.sent)), (1, 1))
        assert chat_finish is not None and chat_finish.usage is not None
        self.assertEqual(chat_finish.usage.cached_input_tokens, 16)
        self.assertIsNotNone(responses_finish)

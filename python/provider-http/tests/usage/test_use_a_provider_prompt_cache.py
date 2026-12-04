# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/usage/use-a-provider-prompt-cache.test.ts
"""Use a provider's prompt cache.

Cache hints are `body` fields: a top-level `cache_control: {"type": "ephemeral"}` on the Messages
API (automatic caching), and a `prompt_cache_key` on chat completions and Open Responses (at most 64
characters there). A key per tenant goes in a per-run model built with its own `body`, which keeps
the agent model's id. Cached reads come back as `cached_input_tokens`, a part of `input_tokens`.
What breaks a cached prefix: anything that changes the system prompt, the tools or an earlier
message, such as compaction or per-step tool selection. Compact in chunks and keep the tool list
stable. Reference: the package README, "Cache hints".
"""

import json

from lugos.core import (
    AbortSignal,
    Budget,
    HttpRequest,
    HttpResponse,
    JsonValue,
    LugosConfigError,
    Usage,
    define_agent,
)
from lugos.provider_http import http_provider
from lugos.testing import OfflineAsyncTestCase

from ..support.cassettes import body_of
from ..support.messages import sse

BASE_URL = "https://inference.example.com/v1"


class Endpoint:
    """An endpoint that keeps each body and answers with a reply whose prefix was cached."""

    def __init__(self) -> None:
        """Start with no body."""
        self.bodies: list[dict[str, JsonValue]] = []

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Keep the body, then answer in the wire format of the URL."""
        self.bodies.append(json.loads(request.body))
        if request.url.endswith("/messages"):
            events: list[JsonValue] = [
                {
                    "type": "message_start",
                    "message": {"usage": {"input_tokens": 4, "cache_read_input_tokens": 900}},
                },
                {
                    "type": "content_block_start",
                    "index": 0,
                    "content_block": {"type": "text", "text": ""},
                },
                {
                    "type": "content_block_delta",
                    "index": 0,
                    "delta": {"type": "text_delta", "text": "Paris."},
                },
                {"type": "content_block_stop", "index": 0},
                {
                    "type": "message_delta",
                    "delta": {"stop_reason": "end_turn"},
                    "usage": {"output_tokens": 3},
                },
                {"type": "message_stop"},
            ]
        else:
            events = [
                {
                    "choices": [
                        {"index": 0, "delta": {"content": "Paris."}, "finish_reason": "stop"}
                    ]
                },
                {
                    "choices": [],
                    "usage": {
                        "prompt_tokens": 904,
                        "completion_tokens": 3,
                        "prompt_tokens_details": {"cached_tokens": 900},
                    },
                },
            ]
        headers = {"content-type": "text/event-stream"}
        return HttpResponse(status=200, headers=headers, body=body_of(sse(events).encode()))


class UseAProviderPromptCacheTest(OfflineAsyncTestCase):
    """use a provider prompt cache."""

    async def test_messages_cache_control(self) -> None:
        """given a Messages model with a top-level cache_control in body, when an agent runs, then
        the body holds the mark and the run usage counts the cached reads
        """
        endpoint = Endpoint()
        model = http_provider(base_url=BASE_URL, transport=endpoint).messages(
            "m", max_tokens=512, body={"cache_control": {"type": "ephemeral"}}
        )
        agent = define_agent(
            name="guide",
            instructions="You answer questions about the city guide below. …",
            model=model,
            budget=Budget(max_steps=2),
        )

        result = await agent.run("What is the capital of France?").result

        self.assertEqual(endpoint.bodies[0]["cache_control"], {"type": "ephemeral"})
        self.assertEqual(
            result.usage, Usage(input_tokens=904, output_tokens=3, cached_input_tokens=900)
        )

    async def test_chat_prompt_cache_key(self) -> None:
        """given a chat model, when each tenant runs with a per-run model whose body holds its
        prompt_cache_key, then each body holds its tenant key; a per-run model with another id is
        refused
        """
        endpoint = Endpoint()
        provider = http_provider(base_url=BASE_URL, transport=endpoint)
        agent = define_agent(name="guide", model=provider.chat("m"), budget=Budget(max_steps=2))

        for tenant in ("tenant-a", "tenant-b"):
            model = provider.chat("m", body={"prompt_cache_key": f"guide-{tenant}"})
            await agent.run("What is the capital of France?", model=model).result

        self.assertEqual(
            [body["prompt_cache_key"] for body in endpoint.bodies],
            ["guide-tenant-a", "guide-tenant-b"],
        )
        # The per-run model must keep the agent model's id: build it from the same model name.
        with self.assertRaisesRegex(LugosConfigError, "same|id"):
            agent.run("Hi", model=provider.chat("other"))

# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/usage/configure-the-provider.test.ts
"""Configure the provider.

User task: point the provider at your endpoint, wherever it runs, and name it. `base_url` is
required (there is no default) and may carry a query such as `?api-version=…`, kept after each
path; `name` prefixes every model id. Building the provider and its models sends nothing; a broken
configuration raises `LugosConfigError` at once.
Guide: the package README, "Bring your own endpoint".
"""

import json
from collections.abc import Callable
from urllib.parse import urlsplit

from lugos.core import (
    AbortController,
    EmbeddingRequest,
    HttpRequest,
    LugosConfigError,
    ModelRequest,
    TextPart,
    TranscriptionRequest,
    UserMessage,
)
from lugos.provider_http import HttpProvider, http_provider
from lugos.testing import OfflineAsyncTestCase

from ..support.cassettes import collect
from ..support.credentials import Endpoint, stream_of

BASE_URL = "https://inference.example.com/v1"
QUESTION = ModelRequest(messages=(UserMessage(content=(TextPart(text="Hi"),)),))


def answer(request: HttpRequest) -> str:
    """Return the reply of every route the provider uses."""
    path = urlsplit(request.url).path
    if path.endswith("/embeddings"):
        return json.dumps({"data": [{"index": 0, "embedding": [1]}]})
    if path.endswith("/audio/transcriptions"):
        return json.dumps({"text": "Hello."})
    if path.endswith("/responses"):
        return stream_of({"type": "response.completed", "response": {"output": []}})
    if path.endswith("/messages"):
        return stream_of(
            {"type": "message_delta", "delta": {"stop_reason": "end_turn"}},
            {"type": "message_stop"},
        )
    return stream_of({"choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]})


class ConfigureTheProviderTest(OfflineAsyncTestCase):
    """Configure the provider."""

    async def test_query_kept(self) -> None:
        """given a base URL with an api-version query and a trailing slash, when each kind of model
        makes a request, then each path joins the base path and the query is kept
        """
        endpoint = Endpoint(answer=answer)
        provider: HttpProvider = http_provider(
            base_url="https://h.example/openai/deployments/d/?api-version=2024-10-21",
            transport=endpoint,
        )
        signal = AbortController().signal

        await collect(provider.chat("m").stream(QUESTION, signal))
        await collect(provider.responses("m").stream(QUESTION, signal))
        await collect(provider.messages("m", max_tokens=10).stream(QUESTION, signal))
        await provider.embedding("e").embed(EmbeddingRequest(values=("a",)), signal)
        await provider.transcription("t").transcribe(
            TranscriptionRequest(audio=bytes([1]), media_type="audio/wav"), signal
        )

        base = "https://h.example/openai/deployments/d"
        self.assertEqual(
            [sent.url for sent in endpoint.sent],
            [
                f"{base}/{path}?api-version=2024-10-21"
                for path in ("chat/completions", "responses", "messages", "embeddings")
            ]
            + [f"{base}/audio/transcriptions?api-version=2024-10-21"],
        )

    def test_model_ids(self) -> None:
        """given a provider name, when models are built, then each model id is <name>:<model>,
        openai-compatible by default, and nothing is sent until a model is used
        """
        endpoint = Endpoint(answer=answer)
        named = http_provider(name="shop-inference", base_url=BASE_URL, transport=endpoint)

        self.assertEqual(named.chat("support-model").id, "shop-inference:support-model")
        self.assertEqual(named.responses("support-model").id, "shop-inference:support-model")
        self.assertEqual(
            named.messages("support-model", max_tokens=10).id, "shop-inference:support-model"
        )
        self.assertEqual(named.embedding("embedder").id, "shop-inference:embedder")
        self.assertEqual(named.transcription("listener").id, "shop-inference:listener")
        self.assertEqual(http_provider(base_url=BASE_URL).chat("m").id, "openai-compatible:m")
        stream = named.chat("support-model").stream(QUESTION, AbortController().signal)
        del stream  # not iterated: no request
        self.assertEqual(endpoint.sent, [])

    def test_broken_configuration(self) -> None:
        """given a broken configuration, when the provider or a model is built, then it throws
        LugosConfigError
        """
        broken: list[Callable[[], object]] = [
            lambda: http_provider(base_url="inference.example.com/v1"),  # not absolute
            lambda: http_provider(base_url="https://inference.example.com/v1#chat"),  # a fragment
            lambda: http_provider(base_url=BASE_URL, max_retries=-1),
            lambda: http_provider(base_url=BASE_URL, max_retries=json.loads("1.5")),
            lambda: http_provider(base_url=BASE_URL, name=""),
            # The chat token field is max_tokens or max_completion_tokens.
            lambda: http_provider(base_url=BASE_URL, max_tokens_field=json.loads('"max_output"')),
            # There is no default URL.
            lambda: http_provider(base_url=json.loads("null")),
            lambda: http_provider(base_url=BASE_URL).chat(""),
        ]
        for index, build in enumerate(broken):
            with self.subTest(index), self.assertRaises(LugosConfigError):
                build()

# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/usage/embed-texts.test.ts
"""Embed texts.

User task: turn texts into vectors through an embeddings endpoint (`POST /embeddings`), for
retrieval for example. `provider.embedding(model_id)` is an `EmbeddingPort`: `embed` returns one
vector per value, in input order, and raises a `ProviderError` when the exchange fails.
Reference: the package README, "Example" and "Behaviour of embedding(modelId).embed(request)".
"""

import json

from lugos.core import AbortController, AbortSignal, EmbeddingRequest, EmbeddingResponse, JsonValue
from lugos.provider_http import ProviderError, http_provider
from lugos.testing import OfflineAsyncTestCase

from ..support.media import Endpoint, header

BASE_URL = "https://inference.example.com/v1"


def signal() -> AbortSignal:
    """Return a signal that never fires."""
    return AbortController().signal


class EmbedTextsTest(OfflineAsyncTestCase):
    """Embed texts."""

    async def test_values_in_order(self) -> None:
        """given three texts, a dimension and a model with its own key, when embed runs, then the
        body lists the values in order with dimensions as floats, the model key wins with JSON
        content type and accept, and the vectors come back in input order whatever the order of
        the response, with the reported prompt tokens
        """
        endpoint = Endpoint(
            {
                "data": [
                    {"index": 2, "embedding": [0.3, 0.3]},
                    {"index": 0, "embedding": [0.1, 0.1]},
                    {"index": 1, "embedding": [0.2, 0.2]},
                ],
                "usage": {"prompt_tokens": 9, "total_tokens": 12},
            }
        )
        provider = http_provider(
            name="p",
            base_url=BASE_URL,
            api_key=lambda _signal: "application-key",
            headers={"content-type": "text/plain", "accept": "text/html"},
            transport=endpoint,
        )
        embedder = provider.embedding("embedder", api_key=lambda _signal: "personal-key")

        response = await embedder.embed(
            EmbeddingRequest(values=("first", "second", "third"), dimensions=2), signal()
        )

        self.assertEqual(embedder.id, "p:embedder")
        self.assertEqual(response.embeddings, ((0.1, 0.1), (0.2, 0.2), (0.3, 0.3)))
        assert response.usage is not None
        self.assertEqual(response.usage.input_tokens, 9)
        self.assertIsNone(response.usage.output_tokens)
        request = endpoint.requests[0]
        self.assertEqual(request.url, f"{BASE_URL}/embeddings")
        self.assertEqual(
            json.loads(request.body),
            {
                "model": "embedder",
                "input": ["first", "second", "third"],
                "dimensions": 2,
                "encoding_format": "float",
            },
        )
        self.assertEqual(header(request, "authorization"), "Bearer personal-key")
        self.assertEqual(header(request, "content-type"), "application/json")
        self.assertEqual(header(request, "accept"), "application/json")

    async def test_no_dimension(self) -> None:
        """given no dimension and a response without usage or indexes, when embed runs, then no
        dimensions are sent, the list order is kept and usage is absent
        """
        endpoint = Endpoint({"data": [{"embedding": [1]}, {"embedding": [2]}]})

        response = await (
            http_provider(base_url=BASE_URL, transport=endpoint)
            .embedding("e")
            .embed(EmbeddingRequest(values=("a", "b")), signal())
        )

        self.assertEqual(response, EmbeddingResponse(embeddings=((1,), (2,))))
        self.assertNotIn("dimensions", json.loads(endpoint.requests[0].body))

    async def test_failures(self) -> None:
        """given a response without exactly one vector of numbers per value, an endpoint error, an
        aborted signal or a key that cannot be read, when embed runs, then it rejects with a
        ProviderError, with the abort reason, or with credentials_unavailable without sending
        anything
        """
        malformed: list[JsonValue] = [
            {},
            {"data": [{"index": 0, "embedding": [1]}]},
            {"data": [{"index": 0, "embedding": [1]}, {"index": 0, "embedding": [2]}]},
            {"data": [{"embedding": [1]}, {"embedding": ["x"]}]},
            {"data": [{"embedding": "AAAA"}, {"embedding": "AAAA"}]},
            {"data": [{"index": 0, "embedding": [1]}, {"index": 2, "embedding": [2]}]},
        ]
        for body in malformed:
            with self.subTest(body=body), self.assertRaises(ProviderError) as raised:
                await (
                    http_provider(base_url=BASE_URL, transport=Endpoint(body))
                    .embedding("e")
                    .embed(EmbeddingRequest(values=("a", "b")), signal())
                )
            error = raised.exception
            self.assertEqual(
                (error.status, error.code, error.retryable), (200, "provider_error", False)
            )

        refused = Endpoint({"error": {"message": "invalid key", "type": "auth"}}, status=401)
        with self.assertRaises(ProviderError) as raised:
            await (
                http_provider(base_url=BASE_URL, transport=refused)
                .embedding("e")
                .embed(EmbeddingRequest(values=("a",)), signal())
            )
        error = raised.exception
        self.assertEqual((error.status, error.provider_code, error.retryable), (401, "auth", False))

        aborted = AbortController()
        reason = RuntimeError("cancelled")
        aborted.abort(reason)
        endpoint = Endpoint({"data": []})
        with self.assertRaises(RuntimeError) as cancelled:
            await (
                http_provider(base_url=BASE_URL, transport=endpoint)
                .embedding("e")
                .embed(EmbeddingRequest(values=("a",)), aborted.signal)
            )
        self.assertIs(cancelled.exception, reason)

        async def no_token(_signal: AbortSignal) -> str:
            raise RuntimeError("no token")

        no_key = http_provider(base_url=BASE_URL, transport=endpoint).embedding(
            "e", api_key=no_token
        )
        with self.assertRaises(ProviderError) as unavailable:
            await no_key.embed(EmbeddingRequest(values=("a",)), signal())
        self.assertEqual(unavailable.exception.code, "credentials_unavailable")
        self.assertEqual(endpoint.requests, [])

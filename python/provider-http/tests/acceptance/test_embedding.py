# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/acceptance/embedding.test.ts
"""FR-P7: embeddings over a hand-written cassette of the OpenAI-compatible wire format."""

from lugos.core import AbortController, EmbeddingRequest, EmbeddingResponse, ReportedUsage
from lugos.provider_http import http_provider
from lugos.testing import OfflineAsyncTestCase

from ..support.cassettes import BASE_URL, cassettes

MODEL_ID = "bge-multilingual-gemma2"


class EmbeddingTest(OfflineAsyncTestCase):
    """httpProvider embedding."""

    async def test_embed(self) -> None:
        """FR-P7: given an embeddings cassette, when embed runs, then the input order is kept and
        dimensions is passed
        """
        transport = cassettes("embeddings")
        model = http_provider(
            name="scaleway",
            base_url=BASE_URL,
            api_key=lambda _signal: "test-key",
            transport=transport,
        ).embedding(MODEL_ID)

        response = await model.embed(
            EmbeddingRequest(values=("first", "second", "third"), dimensions=3),
            AbortController().signal,
        )

        self.assertEqual(model.id, f"scaleway:{MODEL_ID}")
        self.assertEqual(
            [(sent.url, sent.body) for sent in transport.sent],
            [
                (
                    f"{BASE_URL}/embeddings",
                    {
                        "model": MODEL_ID,
                        "input": ["first", "second", "third"],
                        "dimensions": 3,
                        "encoding_format": "float",
                    },
                )
            ],
        )
        # The cassette lists the embeddings out of order; they come back in input order.
        self.assertEqual(
            response,
            EmbeddingResponse(
                embeddings=((0.1, 0.2, 0.3), (0.4, 0.5, 0.6), (0.7, 0.8, 0.9)),
                usage=ReportedUsage(input_tokens=6),
            ),
        )

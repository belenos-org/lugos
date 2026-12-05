# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""`hash_embedder` against `conformance/fixtures/rag/hash-embedder.json` (FR-LANG30, FR-LANG31).

Each case is what the reference's `hashEmbedder({ dimensions })` returns for its request: texts
with case, punctuation, accents, compatibility characters, digits, other scripts and none, so the
tokens (NFKC, runs of letters and digits), the FNV-1a hash over UTF-16 code units and the
normalisation are pinned, byte for byte in canonical JSON.
"""

import json
from pathlib import Path

from lugos.core import AbortController, EmbeddingRequest, JsonValue
from lugos.testing import OfflineAsyncTestCase, canonical, hash_embedder

FIXTURE = Path(__file__).resolve().parents[4] / "conformance" / "fixtures" / "rag"


class HashEmbedderFixtureTest(OfflineAsyncTestCase):
    """The hash embedder's vectors are the reference's."""

    async def test_cases(self) -> None:
        """FR-LANG31: given conformance/fixtures/rag/hash-embedder.json, when hash_embedder embeds
        each case's request, then the canonical text of its dimensions, request, embeddings and
        usage equals the case's, byte for byte
        """
        fixture = json.loads((FIXTURE / "hash-embedder.json").read_text("utf-8"))
        self.assertEqual(len(fixture["cases"]), 10)
        for case in fixture["cases"]:
            with self.subTest(case["name"]):
                expected = json.loads(case["json"])
                request = expected["request"]
                response = await hash_embedder(expected["dimensions"]).embed(
                    EmbeddingRequest(
                        values=tuple(request["values"]), dimensions=request.get("dimensions")
                    ),
                    AbortController().signal,
                )
                usage: JsonValue = (
                    None if response.usage is None else {"inputTokens": response.usage.input_tokens}
                )
                embeddings: JsonValue = [
                    [value for value in vector] for vector in response.embeddings
                ]
                actual: JsonValue = {
                    "dimensions": expected["dimensions"],
                    "request": request,
                    "embeddings": embeddings,
                    "usage": usage,
                }
                self.assertEqual(canonical(actual), case["json"])

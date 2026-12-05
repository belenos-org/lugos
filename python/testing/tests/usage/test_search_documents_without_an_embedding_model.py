# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/testing/test/usage/search-documents-without-an-embedding-model.test.ts
"""Task: test retrieval offline, with hash_embedder in place of an embedding model and
memory_vector_port in place of a vector database.

hash_embedder captures shared words, not meaning: it makes retrieval tests deterministic, not
good. The VectorPort contract that memory_vector_port passes is in
test_check_a_vector_port_with_the_contract.py.
"""

import json
import math
from collections.abc import Sequence

from lugos.core import (
    AbortController,
    EmbeddingRequest,
    LugosConfigError,
    ReportedUsage,
    VectorHit,
    VectorRecord,
)
from lugos.testing import OfflineAsyncTestCase, hash_embedder, memory_vector_port

signal = AbortController().signal


def dot(a: Sequence[float], b: Sequence[float]) -> float:
    """Return the dot product of two vectors."""
    return sum(x * y for x, y in zip(a, b, strict=True))


def length(vector: Sequence[float]) -> float:
    """Return the Euclidean length: a sum of squares and a square root, exact IEEE 754 steps."""
    total = 0.0
    for value in vector:
        total += value * value
    return math.sqrt(total)


class SearchDocumentsWithoutAnEmbeddingModelTest(OfflineAsyncTestCase):
    """Search documents without an embedding model."""

    async def test_filtered_query(self) -> None:
        """given a hashEmbedder and a memoryVectorPort, when published and draft chunks are
        stored and a filtered query runs, then only the published chunk that shares the query
        words comes back, without its vector
        """
        embedder = hash_embedder(64)
        texts = ("Published: how to brew tea", "Draft: tea tasting notes", "Published: bikes")
        embeddings = (await embedder.embed(EmbeddingRequest(values=texts), signal)).embeddings

        port = memory_vector_port()
        await port.replace_document(
            "notes",
            "v1",
            [
                VectorRecord(
                    id=f"notes#{index}",
                    document_id="notes",
                    content=content,
                    metadata={"status": "draft" if content.startswith("Draft") else "published"},
                    vector=embeddings[index],
                )
                for index, content in enumerate(texts)
            ],
        )
        query = (await embedder.embed(EmbeddingRequest(values=("brew tea",)), signal)).embeddings[0]
        hits = await port.query(query, 1, [{"status": "published"}])

        self.assertEqual(len(hits), 1)
        self.assertEqual(
            hits[0],
            VectorHit(
                id="notes#0",
                document_id="notes",
                content="Published: how to brew tea",
                metadata={"status": "published"},
                similarity=hits[0].similarity,
            ),
        )
        self.assertIsInstance(hits[0].similarity, float)
        self.assertEqual(await port.fingerprint("notes"), "v1")
        # top_k below 1 returns nothing.
        self.assertEqual(list(await port.query(query, 0, [])), [])

    async def test_embeddings(self) -> None:
        """given hashEmbedder, when it embeds texts, then each vector has the given size and
        length 1, is the same on every run, and texts sharing words are close whatever their case
        and punctuation
        """
        embedder = hash_embedder(256)
        self.assertEqual(embedder.id, "hash:256")
        values = (
            "Published articles about cats",
            "published ARTICLES, about cats!",
            "quantum flux",
        )
        first = await embedder.embed(EmbeddingRequest(values=values), signal)
        again = await hash_embedder(256, id="hash:other").embed(
            EmbeddingRequest(values=values), signal
        )

        self.assertEqual(first.embeddings, again.embeddings)
        for vector in first.embeddings:
            self.assertEqual(len(vector), 256)
            self.assertAlmostEqual(length(vector), 1, places=10)
        self.assertEqual(first.usage, ReportedUsage(input_tokens=10))
        a, b, c = first.embeddings
        self.assertAlmostEqual(dot(a, b), 1, places=10)
        self.assertLess(dot(a, c), 0.5)

    async def test_dimensions_and_zero_vector(self) -> None:
        """given hashEmbedder, when a request asks for other dimensions or holds no word, then it
        honours the dimensions and gives a zero vector, which every stored chunk scores 0 against
        """
        embedder = hash_embedder(8)
        request = EmbeddingRequest(values=("  ?! ",), dimensions=4)
        embeddings = (await embedder.embed(request, signal)).embeddings
        self.assertEqual(embeddings, ((0, 0, 0, 0),))

        port = memory_vector_port()
        chunk = VectorRecord(
            id="a#0", document_id="a", content="a", metadata={}, vector=(1, 0, 0, 0)
        )
        await port.replace_document("a", "f", [chunk])
        self.assertEqual(
            list(await port.query(embeddings[0], 1, [])),
            [VectorHit(id="a#0", document_id="a", content="a", metadata={}, similarity=0)],
        )

    async def test_plain_arithmetic(self) -> None:
        """Regression: 2cffbef (Math.hypot gave other last digits on Bun and Node): given
        memoryVectorPort, when it scores, then similarity is the cosine computed with plain
        arithmetic, so Bun and Node give the same digits
        """
        # Words weighted 1, 2 or 3 times: the text's vector is the normalised weighted sum of each
        # word's vector, with every length computed as a sum of squares and a square root.
        embedder = hash_embedder(5)
        words = "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu".split(" ")
        text = " ".join(word for index, word in enumerate(words) for _ in range(index % 3 + 1))
        single = await embedder.embed(EmbeddingRequest(values=tuple(words)), signal)
        raw = [0.0] * 5
        for index, embedding in enumerate(single.embeddings):
            for at, value in enumerate(embedding):
                raw[at] += value * (index % 3 + 1)
        vector = (await embedder.embed(EmbeddingRequest(values=(text,)), signal)).embeddings[0]
        self.assertEqual(list(vector), [value / length(raw) for value in raw])

        # [0, 0, 3, 1, 2] is a vector whose math.hypot differs from that in the last digit.
        v = (0.0, 0.0, 3.0, 1.0, 2.0)
        port = memory_vector_port()
        chunks = [VectorRecord(id="v", document_id="v", content="v", metadata={}, vector=v)]
        await port.replace_document("v", "f", chunks)
        hits = await port.query(v, 1, [])
        self.assertEqual(hits[0].similarity, 14 / (length(v) * length(v)))

    async def test_errors(self) -> None:
        """given the errors a user meets, when dimensions are not a positive integer, a query
        vector has another size, or the signal is aborted, then each fails with a clear error
        """
        with self.assertRaises(LugosConfigError):
            hash_embedder(0)
        with self.assertRaises(LugosConfigError):
            hash_embedder(json.loads("1.5"))

        port = memory_vector_port()
        chunks = [VectorRecord(id="a#0", document_id="a", content="a", metadata={}, vector=(1, 0))]
        await port.replace_document("a", "f", chunks)
        with self.assertRaisesRegex(ValueError, "dimensions"):
            await port.query((1, 0, 0), 1, [])

        controller = AbortController()
        controller.abort(RuntimeError("the user left"))
        with self.assertRaisesRegex(RuntimeError, "the user left"):
            await hash_embedder(8).embed(EmbeddingRequest(values=("a",)), controller.signal)

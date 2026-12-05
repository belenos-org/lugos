# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/rag/test/usage/retrieve-passages.test.ts
"""Task: retrieve the passages that answer a question, or abstain when none is relevant enough.

The guide indexes documents and retrieves from them with `memory_vector_port`:
https://github.com/belenos-org/lugos/blob/main/docs/guides/rag.md#a-complete-program
The first test does the same over a small index; the others use a vector store adapter that
returns hits with chosen similarities, to show exactly which passages a retrieval keeps.
"""

import json
import math
from collections.abc import Mapping, Sequence

from lugos.core import (
    AbortController,
    AbortSignal,
    EmbeddingRequest,
    EmbeddingResponse,
    Filter,
    JsonValue,
    LugosConfigError,
    LugosError,
    VectorHit,
    VectorRecord,
)
from lugos.rag import (
    ChunkOptions,
    Passage,
    Retrieval,
    Retriever,
    SourceDocument,
    index_documents,
    retriever,
)
from lugos.testing import OfflineAsyncTestCase, hash_embedder, memory_vector_port


class StoreReturning:
    """A vector store adapter whose query returns `hits` as they are."""

    def __init__(self, hits: Sequence[VectorHit]) -> None:
        """Keep the hits."""
        self.hits = hits

    async def replace_document(
        self, document_id: str, fingerprint: str, chunks: Sequence[VectorRecord]
    ) -> None:
        """Store nothing."""

    async def fingerprint(self, document_id: str) -> str | None:
        """Know nothing."""
        return None

    async def delete_document(self, document_id: str) -> None:
        """Delete nothing."""

    async def query(
        self, vector: Sequence[float], top_k: int, filter: Filter
    ) -> Sequence[VectorHit]:
        """Return the hits."""
        return self.hits


def hit(id: str, similarity: float, metadata: Mapping[str, JsonValue] | None = None) -> VectorHit:
    """Return a published hit of the editorial team."""
    return VectorHit(
        id=id,
        document_id=id.split("#")[0],
        content=f"Content of {id}.",
        metadata={"status": "published", "title": f"Title of {id}", "owner": "editorial"}
        if metadata is None
        else metadata,
        similarity=similarity,
    )


PUBLISHED: Filter = [{"status": "published"}]


class Silent:
    """An embedder that returns no embedding."""

    id = "silent"

    async def embed(self, request: EmbeddingRequest, signal: AbortSignal) -> EmbeddingResponse:
        """Return nothing."""
        return EmbeddingResponse(embeddings=())


class Stopping:
    """An embedding adapter that stops when its signal is aborted, as an HTTP request does."""

    id = "hash:8"

    async def embed(self, request: EmbeddingRequest, signal: AbortSignal) -> EmbeddingResponse:
        """Raise the signal's reason once it has fired, else embed."""
        signal.throw_if_aborted()
        return await hash_embedder(8).embed(request, signal)


class RetrievePassagesTest(OfflineAsyncTestCase):
    """Retrieve passages."""

    async def test_three_articles(self) -> None:
        """given three indexed articles, when the retriever is asked about one of them, then that
        article comes first and up to topK passages come back with an empty source by default, or
        with the heading of their section through sourceKeys; with a calibrated minSimilarity,
        only it passes, and a question the articles cannot answer abstains
        """
        embedder = hash_embedder(256)
        vectors = memory_vector_port()
        await index_documents(
            embedder=embedder,
            vectors=vectors,
            chunking=ChunkOptions(size=400, overlap=40),
            documents=[
                SourceDocument(
                    document_id="bread",
                    text="# Bread\n\nBread rises with yeast, flour and water.",
                    metadata={"status": "published", "owner": "bakery"},
                ),
                SourceDocument(
                    document_id="tides",
                    text="# Tides\n\nTides follow the Moon and the Sun.",
                    metadata={"status": "published", "owner": "harbour"},
                ),
                SourceDocument(
                    document_id="trains",
                    text="# Trains\n\nTrains leave the station every hour.",
                    metadata={"status": "published", "owner": "railway"},
                ),
            ],
        )
        # mandatory_filter is required, and an empty one raises LugosConfigError: every retrieval
        # is restricted to what the caller may read, even through a store that ignores filters
        # (test_restrict_retrieval_with_a_mandatory_filter shows it). Here, only published ones.

        # No threshold: the best three, best first. No source_keys: no metadata reaches the model.
        all = await retriever(
            embedder=embedder, vectors=vectors, mandatory_filter=PUBLISHED, top_k=3
        ).retrieve("What do the tides follow?")
        self.assertEqual(
            [(passage.id, passage.source) for passage in all.passages],
            [("tides#0", {}), ("trains#0", {}), ("bread#0", {})],
        )

        # index_documents stores each chunk's section heading as headingPath metadata: list it in
        # source_keys to give each passage the heading of its section.
        with_headings = retriever(
            embedder=embedder,
            vectors=vectors,
            mandatory_filter=PUBLISHED,
            top_k=1,
            source_keys=["headingPath"],
        )
        heading = (await with_headings.retrieve("What do the tides follow?")).passages[0]
        self.assertEqual(heading.source, {"headingPath": ["Tides"]})

        # Calibrated on the out-of-corpus question below: it scores 0.27 with this embedder.
        calibrated = retriever(
            embedder=embedder,
            vectors=vectors,
            mandatory_filter=PUBLISHED,
            top_k=3,
            min_similarity=0.35,
        )
        tides = await calibrated.retrieve("What do the tides follow?")
        self.assertEqual(
            [passage.content for passage in tides.passages], ["Tides follow the Moon and the Sun."]
        )
        self.assertEqual(
            await calibrated.retrieve("Which colour is the office cat?"),
            Retrieval(abstain=True, passages=()),
        )

    async def test_min_similarity(self) -> None:
        """FR-R3: given a minSimilarity and hits above and below it, when the retriever runs,
        then below it the result is { abstain: true, passages: [] }, otherwise passages in
        descending similarity, at most topK, each with id, documentId, content, similarity and
        source
        """

        def search(hits: Sequence[VectorHit]) -> Retriever:
            return retriever(
                embedder=hash_embedder(8),
                vectors=StoreReturning(hits),
                mandatory_filter=PUBLISHED,
                top_k=3,
                min_similarity=0.8,  # calibrated on questions the corpus cannot answer
                source_keys=["title"],  # the metadata the model may see; `owner` stays private
            )

        below = search([hit("d#0", 0.5), hit("f#0", 0.79)])
        self.assertEqual(
            await below.retrieve("Who owns the moon?"), Retrieval(abstain=True, passages=())
        )

        exactly = search([hit("g#0", 0.8)])
        self.assertEqual(
            [passage.id for passage in (await exactly.retrieve("Anything?")).passages], ["g#0"]
        )

        similarities = {"a#0": 0.9, "b#0": 0.9, "c#0": 0.95, "d#0": 0.5, "e#0": 0.85, "f#0": 0.79}
        mixed = search(
            [hit(id, similarities[id]) for id in ["b#0", "d#0", "a#0", "c#0", "e#0", "f#0"]]
        )
        retrieval = await mixed.retrieve("Anything?")
        # The store's order does not matter: the same hits reversed give the same passages.
        reversed = search(
            [hit(id, similarities[id]) for id in ["f#0", "e#0", "c#0", "a#0", "d#0", "b#0"]]
        )
        self.assertEqual(
            [passage.id for passage in (await reversed.retrieve("Anything?")).passages],
            ["c#0", "a#0", "b#0"],
        )
        # Best first, equal similarities by id, at most top_k: e#0 (0.85) is the fourth, left out.
        self.assertEqual(
            retrieval,
            Retrieval(
                abstain=False,
                passages=(
                    Passage(
                        id="c#0",
                        document_id="c",
                        content="Content of c#0.",
                        similarity=0.95,
                        source={"title": "Title of c#0"},
                    ),
                    Passage(
                        id="a#0",
                        document_id="a",
                        content="Content of a#0.",
                        similarity=0.9,
                        source={"title": "Title of a#0"},
                    ),
                    Passage(
                        id="b#0",
                        document_id="b",
                        content="Content of b#0.",
                        similarity=0.9,
                        source={"title": "Title of b#0"},
                    ),
                ),
            ),
        )

    async def test_invalid_options(self) -> None:
        """given a topK that is not a positive integer or a minSimilarity that is not finite, when
        the retriever is created, then LugosConfigError is thrown; given an embedder that returns
        no embedding, when it retrieves, then it rejects with LugosError embedding_invalid
        """
        embedder = hash_embedder(8)
        vectors = StoreReturning([])
        for top_k in [0, -1, json.loads("1.5"), json.loads("NaN")]:
            with self.subTest(top_k=top_k), self.assertRaises(LugosConfigError):
                retriever(
                    embedder=embedder, vectors=vectors, mandatory_filter=PUBLISHED, top_k=top_k
                )
        for min_similarity in [math.nan, math.inf, -math.inf]:
            with self.subTest(min_similarity=min_similarity), self.assertRaises(LugosConfigError):
                retriever(
                    embedder=embedder,
                    vectors=vectors,
                    mandatory_filter=PUBLISHED,
                    top_k=3,
                    min_similarity=min_similarity,
                )

        search = retriever(embedder=Silent(), vectors=vectors, mandatory_filter=PUBLISHED, top_k=3)
        with self.assertRaises(LugosError) as raised:
            await search.retrieve("Anything?")
        self.assertEqual(raised.exception.code, "embedding_invalid")

    async def test_abort(self) -> None:
        """given a signal that the application aborts, when the retriever runs, then the embedder
        receives that signal and the retrieval rejects with its reason
        """
        search = retriever(
            embedder=Stopping(),
            vectors=StoreReturning([hit("a#0", 0.9)]),
            mandatory_filter=PUBLISHED,
            top_k=3,
        )
        request = AbortController()
        reason = RuntimeError("the user closed the page")
        request.abort(reason)

        with self.assertRaises(RuntimeError) as raised:
            await search.retrieve("Anything?", signal=request.signal)
        self.assertIs(raised.exception, reason)

    async def test_source_keys(self) -> None:
        """given sourceKeys naming a key some passages lack and an inherited key, and a store that
        also returns hits outside the mandatory filter, when the retriever runs, then those hits
        are dropped and each source holds only the listed keys the passage itself has
        """
        search = retriever(
            embedder=hash_embedder(8),
            vectors=StoreReturning(
                [
                    hit("a#0", 0.5, {"status": "published", "title": "A", "secret": "s"}),
                    hit("b#0", 0.9, {"status": "draft", "title": "B"}),
                    hit("c#0", 0.7, {"title": "C"}),
                    hit("d#0", 0.6, {"status": "published"}),
                ]
            ),
            mandatory_filter=PUBLISHED,
            top_k=5,
            source_keys=["title", "__proto__", "__class__", "get"],
        )

        passages = (await search.retrieve("Anything?")).passages

        self.assertEqual(
            [(passage.id, passage.source) for passage in passages],
            [("d#0", {}), ("a#0", {"title": "A"})],
        )

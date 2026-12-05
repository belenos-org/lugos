# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/rag/test/usage/index-documents.test.ts
"""Task: index documents into your vector store, and index them again when they change.

The guide runs a first indexing and a second one that finds nothing changed:
https://github.com/belenos-org/lugos/blob/main/docs/guides/rag.md#failure-cases
These tests show what is re-embedded, what each stored chunk holds, and how indexing fails.
"""

import re
import unicodedata
from collections.abc import Sequence

from lugos.core import (
    AbortController,
    AbortSignal,
    EmbeddingPort,
    EmbeddingRequest,
    EmbeddingResponse,
    Filter,
    LugosConfigError,
    LugosError,
    VectorHit,
    VectorPort,
    VectorRecord,
)
from lugos.rag import ChunkOptions, IndexReport, SourceDocument, chunk_markdown, index_documents
from lugos.testing import OfflineAsyncTestCase, hash_embedder, memory_vector_port

signal = AbortController().signal


class RecordingEmbedder:
    """Wraps an embedding model to record the values it is given."""

    def __init__(self, model: EmbeddingPort) -> None:
        """Wrap `model`."""
        self.model = model
        self.embedded: list[list[str]] = []
        self.id = model.id

    async def embed(self, request: EmbeddingRequest, signal: AbortSignal) -> EmbeddingResponse:
        """Record the values, then embed them."""
        self.embedded.append(list(request.values))
        return await self.model.embed(request, signal)


class RecordingVectors:
    """Wraps a vector store to record the chunk ids of each replacement."""

    def __init__(self, store: VectorPort) -> None:
        """Wrap `store`."""
        self.store = store
        self.written: list[tuple[str, list[str]]] = []

    async def replace_document(
        self, document_id: str, fingerprint: str, chunks: Sequence[VectorRecord]
    ) -> None:
        """Record, then replace."""
        self.written.append((document_id, [chunk.id for chunk in chunks]))
        await self.store.replace_document(document_id, fingerprint, chunks)

    async def fingerprint(self, document_id: str) -> str | None:
        """Delegate."""
        return await self.store.fingerprint(document_id)

    async def delete_document(self, document_id: str) -> None:
        """Delegate."""
        await self.store.delete_document(document_id)

    async def query(
        self, vector: Sequence[float], top_k: int, filter: Filter
    ) -> Sequence[VectorHit]:
        """Delegate."""
        return await self.store.query(vector, top_k, filter)


class Returning:
    """An embedder that returns `count` embeddings, whatever it is asked."""

    def __init__(self, count: int) -> None:
        """Keep the count."""
        self.count = count
        self.id = f"returns-{count}"

    async def embed(self, request: EmbeddingRequest, signal: AbortSignal) -> EmbeddingResponse:
        """Return `count` embeddings."""
        return EmbeddingResponse(embeddings=tuple((1.0, 0.0) for _ in range(self.count)))


class Stopping:
    """An embedding adapter that stops when its signal is aborted, as an HTTP request does."""

    def __init__(self, model: EmbeddingPort) -> None:
        """Wrap `model`."""
        self.model = model
        self.id = model.id
        self.calls = 0

    async def embed(self, request: EmbeddingRequest, signal: AbortSignal) -> EmbeddingResponse:
        """Raise the signal's reason once it has fired, else embed."""
        self.calls += 1
        signal.throw_if_aborted()
        return await self.model.embed(request, signal)


async def first_vector(model: EmbeddingPort, text: str) -> Sequence[float]:
    """Return the embedding of `text`."""
    return (await model.embed(EmbeddingRequest(values=(text,)), signal)).embeddings[0]


class IndexDocumentsTest(OfflineAsyncTestCase):
    """Index documents."""

    async def test_unchanged_and_changed(self) -> None:
        """FR-R5: given an indexed document, when it is indexed again unchanged and then changed,
        then unchanged makes 0 embedding calls and no write, and changed is re-embedded and
        replaced atomically with ids <documentId>#<index>
        """
        # The embedding model and the vector store, wrapped to record the work they are given.
        model = hash_embedder(64)
        embedder = RecordingEmbedder(model)
        store = memory_vector_port()
        vectors = RecordingVectors(store)
        chunking = ChunkOptions(size=60, overlap=10)
        text = (
            "# Café\n\nWe open at eight and serve breakfast until eleven, every day of the week."
            "\n\n## Menu\n\nCoffee, tea, croissants and a soup of the day."
        )

        async def index(document_text: str) -> IndexReport:
            return await index_documents(
                embedder=embedder,
                vectors=vectors,
                chunking=chunking,
                documents=[
                    SourceDocument(
                        document_id="cafe", text=document_text, metadata={"status": "published"}
                    )
                ],
            )

        self.assertEqual(await index(text), IndexReport(indexed=("cafe",), unchanged=()))
        embedder.embedded.clear()
        vectors.written.clear()

        # The same text saved by another editor: decomposed accents and Windows line endings.
        windows = unicodedata.normalize("NFD", text).replace("\n", "\r\n")
        self.assertEqual(await index(windows), IndexReport(indexed=(), unchanged=("cafe",)))
        self.assertEqual(embedder.embedded, [])
        self.assertEqual(vectors.written, [])

        changed = f"{text}\n\n## Hours\n\nClosed on public holidays."
        self.assertEqual(await index(changed), IndexReport(indexed=("cafe",), unchanged=()))
        contents = [chunk.content for chunk in chunk_markdown(changed, chunking)]
        self.assertEqual(embedder.embedded, [contents])  # one embedding call for the whole document
        ids = ["cafe#0", "cafe#1", "cafe#2", "cafe#3"]  # f"{document_id}#{index}", from 0
        self.assertEqual(len(contents), len(ids))
        self.assertEqual(vectors.written, [("cafe", ids)])  # one atomic replacement
        stored = await store.query(await first_vector(model, "breakfast"), 100, [])
        self.assertEqual(sorted(hit.id for hit in stored), sorted(ids))

    async def test_corpus_report(self) -> None:
        """given two indexed documents, when the corpus is indexed again with the first
        unchanged, the second edited and a new third added, then the report lists the edited and
        new documents as indexed and the first as unchanged, in input order
        """
        embedder = hash_embedder(64)
        vectors = memory_vector_port()
        chunking = ChunkOptions(size=200, overlap=20)
        faq = SourceDocument(document_id="faq", text="# FAQ\n\nAsk us anything.")
        hours = SourceDocument(document_id="hours", text="# Hours\n\nOpen at eight.")
        menu = SourceDocument(document_id="menu", text="# Menu\n\nSoup of the day.")
        await index_documents(
            embedder=embedder, vectors=vectors, chunking=chunking, documents=[faq, hours]
        )

        edited = SourceDocument(document_id="hours", text="# Hours\n\nOpen at nine.")
        report = await index_documents(
            embedder=embedder, vectors=vectors, chunking=chunking, documents=[faq, edited, menu]
        )

        self.assertEqual(report, IndexReport(indexed=("hours", "menu"), unchanged=("faq",)))

    async def test_metadata_chunking_and_model(self) -> None:
        """given an indexed draft, when it is published, re-chunked with another size or embedded
        by another model, then it is indexed again each time, and each stored chunk carries the
        document metadata and its heading path, so a filter on the metadata finds it
        """
        vectors = memory_vector_port()
        embedder = hash_embedder(64)
        text = "# Tides\n\nTides follow the Moon."

        draft = SourceDocument(
            document_id="tides",
            text=text,
            metadata={"status": "draft", "author": "ana", "review": [{"by": "li", "at": 1}]},
        )
        chunking = ChunkOptions(size=200, overlap=20)
        await index_documents(
            embedder=embedder, vectors=vectors, chunking=chunking, documents=[draft]
        )

        # The same metadata in another key order is the same document.
        reordered = SourceDocument(
            document_id="tides",
            text=text,
            metadata={"review": [{"at": 1, "by": "li"}], "author": "ana", "status": "draft"},
        )
        self.assertEqual(
            await index_documents(
                embedder=embedder, vectors=vectors, chunking=chunking, documents=[reordered]
            ),
            IndexReport(indexed=(), unchanged=("tides",)),
        )

        published = SourceDocument(
            document_id="tides", text=text, metadata={"status": "published", "author": "ana"}
        )
        self.assertEqual(
            await index_documents(
                embedder=embedder, vectors=vectors, chunking=chunking, documents=[published]
            ),
            IndexReport(indexed=("tides",), unchanged=()),
        )
        hits = await vectors.query(
            await first_vector(embedder, "Moon"), 1, [{"status": "published"}]
        )
        self.assertEqual(
            (hits[0].id, hits[0].document_id, hits[0].content, hits[0].metadata),
            (
                "tides#0",
                "tides",
                "Tides follow the Moon.",
                {"status": "published", "author": "ana", "headingPath": ["Tides"]},
            ),
        )

        resized = ChunkOptions(size=100, overlap=20)
        self.assertEqual(
            await index_documents(
                embedder=embedder, vectors=vectors, chunking=resized, documents=[published]
            ),
            IndexReport(indexed=("tides",), unchanged=()),
        )
        overlapped = ChunkOptions(size=100, overlap=10)
        report = await index_documents(
            embedder=embedder, vectors=vectors, chunking=overlapped, documents=[published]
        )
        self.assertEqual(report.indexed, ("tides",))

        new_model = hash_embedder(64, id="hash:64:v2")
        self.assertEqual(
            await index_documents(
                embedder=new_model, vectors=vectors, chunking=overlapped, documents=[published]
            ),
            IndexReport(indexed=("tides",), unchanged=()),
        )

    async def test_wrong_embedding_count(self) -> None:
        """given an embedder that returns fewer or more embeddings than chunks, when documents
        are indexed, then indexing rejects with LugosError embedding_invalid and writes nothing of
        the document; invalid chunk options reject with LugosConfigError
        """
        vectors = memory_vector_port()
        documents = [SourceDocument(document_id="faq", text="One short paragraph.")]
        chunking = ChunkOptions(size=100, overlap=0)

        for embedder in (Returning(0), Returning(2)):
            with self.subTest(embedder.id):
                with self.assertRaises(LugosError) as raised:
                    await index_documents(
                        embedder=embedder, vectors=vectors, chunking=chunking, documents=documents
                    )
                self.assertEqual(raised.exception.code, "embedding_invalid")
                self.assertIsNone(await vectors.fingerprint("faq"))

        with self.assertRaises(LugosConfigError):
            await index_documents(
                embedder=Returning(1),
                vectors=vectors,
                chunking=ChunkOptions(size=100, overlap=100),
                documents=documents,
            )

    async def test_abort(self) -> None:
        """given a signal that the application aborts, when documents are indexed, then the
        embedder receives that signal and indexing rejects with its reason
        """
        embedder = Stopping(hash_embedder(16))
        shutdown = AbortController()
        reason = RuntimeError("the server is shutting down")
        shutdown.abort(reason)

        with self.assertRaises(RuntimeError) as raised:
            await index_documents(
                embedder=embedder,
                vectors=memory_vector_port(),
                chunking=ChunkOptions(size=100, overlap=0),
                documents=[SourceDocument(document_id="faq", text="One short paragraph.")],
                signal=shutdown.signal,
            )

        self.assertIs(raised.exception, reason)
        self.assertEqual(embedder.calls, 1)

    async def test_empty_text(self) -> None:
        """given an indexed document whose text becomes empty, when it is indexed again, then its
        chunks are replaced by none without an embedding call, and the store keeps its new
        fingerprint
        """
        model = hash_embedder(16)
        embedder = RecordingEmbedder(model)
        vectors = memory_vector_port()

        async def index(text: str) -> IndexReport:
            return await index_documents(
                embedder=embedder,
                vectors=vectors,
                chunking=ChunkOptions(size=100, overlap=0),
                documents=[SourceDocument(document_id="faq", text=text)],
            )

        await index("# FAQ\n\nAsk us anything.")
        before = await vectors.fingerprint("faq")
        self.assertRegex(before or "", re.compile(r"^[0-9a-f]{64}\Z"))  # a SHA-256, in hexadecimal
        embedder.embedded.clear()

        self.assertEqual(await index(""), IndexReport(indexed=("faq",), unchanged=()))

        self.assertEqual(embedder.embedded, [])
        self.assertEqual(
            list(await vectors.query(await first_vector(model, "anything"), 10, [])), []
        )
        self.assertNotEqual(await vectors.fingerprint("faq"), before)
        self.assertEqual(await index(""), IndexReport(indexed=(), unchanged=("faq",)))

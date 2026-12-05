# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/usage/search-documents-through-a-vector-port.test.ts
"""Search documents through a vector port.

Task: give an agent a search tool over the application's documents, through the two retrieval
ports the core defines: an `EmbeddingPort` turns text into vectors and a `VectorPort` stores and
queries them, keeping only hits whose metadata matches a `Filter` (`matches_filter` is the one
rule). Both adapters are written here in memory; lugos-rag builds retrieval on the same ports.
Guide: python/core/README.md, API surface, `VectorPort` and `matches_filter`.
"""

import json
import math
from collections.abc import AsyncIterator, Sequence
from dataclasses import dataclass

from lugos.core import (
    AbortController,
    AbortSignal,
    Budget,
    EmbeddingPort,
    EmbeddingRequest,
    EmbeddingResponse,
    Filter,
    FilterClause,
    FinishPart,
    FinishReason,
    JsonValue,
    ModelRequest,
    ModelStreamPart,
    ReportedUsage,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    VectorHit,
    VectorPort,
    VectorRecord,
    define_agent,
    matches_filter,
    message_to_json,
)
from lugos.testing import OfflineAsyncTestCase, OfflineTestCase


class Letters:
    """A toy embedder: letter counts, enough to rank documents that share words with a query."""

    id = "toy:letters"

    async def embed(self, request: EmbeddingRequest, signal: AbortSignal) -> EmbeddingResponse:
        """Count each letter a to z of every value."""

        def vector(text: str) -> tuple[float, ...]:
            lower = text.lower()
            return tuple(float(lower.count(chr(97 + at))) for at in range(26))

        return EmbeddingResponse(
            embeddings=tuple(vector(value) for value in request.values),
            usage=ReportedUsage(input_tokens=len("".join(request.values))),
        )


letters: EmbeddingPort = Letters()


def cosine(a: Sequence[float], b: Sequence[float]) -> float:
    """Return the cosine of two vectors, 0 against a zero vector."""
    dot = sum(x * y for x, y in zip(a, b, strict=False))
    norms = math.sqrt(sum(x * x for x in a)) * math.sqrt(sum(x * x for x in b))
    return dot / (norms or 1)


class MemoryVectors:
    """An in-memory vector store; a real adapter would be a database."""

    def __init__(self) -> None:
        """Start empty."""
        self._documents: dict[str, tuple[str, tuple[VectorRecord, ...]]] = {}

    async def replace_document(
        self, document_id: str, fingerprint: str, chunks: Sequence[VectorRecord]
    ) -> None:
        """Replace the document's chunks and fingerprint at once."""
        self._documents[document_id] = (fingerprint, tuple(chunks))

    async def fingerprint(self, document_id: str) -> str | None:
        """Return the document's fingerprint, or None."""
        stored = self._documents.get(document_id)
        return None if stored is None else stored[0]

    async def delete_document(self, document_id: str) -> None:
        """Forget the document."""
        self._documents.pop(document_id, None)

    async def query(self, vector: Sequence[float], top_k: int, filter: Filter) -> list[VectorHit]:
        """Return the best `top_k` chunks whose metadata matches `filter`."""
        hits = [
            VectorHit(
                id=chunk.id,
                document_id=chunk.document_id,
                content=chunk.content,
                metadata=chunk.metadata,
                similarity=cosine(vector, chunk.vector),
            )
            for _, chunks in self._documents.values()
            for chunk in chunks
            if matches_filter(chunk.metadata, filter)
        ]
        return sorted(hits, key=lambda hit: -hit.similarity)[:top_k]


async def index(vectors: VectorPort, document_id: str, tenant: str, texts: Sequence[str]) -> None:
    """Embed `texts` and store them as the chunks of one document."""
    response = await letters.embed(EmbeddingRequest(values=tuple(texts)), AbortController().signal)
    chunks = [
        VectorRecord(
            id=f"{document_id}#{at}",
            document_id=document_id,
            content=content,
            metadata={"tenant": tenant, "public": tenant == "acme"},
            vector=response.embeddings[at],
        )
        for at, content in enumerate(texts)
    ]
    await vectors.replace_document(document_id, f"v1:{len(texts)}", chunks)


@dataclass(frozen=True)
class Caller:
    """The caller, from the application's authentication."""

    tenant: str


class ScriptedModel:
    """Model call n streams turn n of the script, and keeps the request it received."""

    id = "test:scripted"

    def __init__(self, turns: Sequence[Sequence[ModelStreamPart]]) -> None:
        """Keep the script."""
        self.requests: list[ModelRequest] = []
        self._turns = turns

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Stream the next turn."""
        self.requests.append(request)
        for part in self._turns[len(self.requests) - 1]:
            yield part


class SearchDocumentsThroughAVectorPortTest(OfflineAsyncTestCase):
    """Search documents through a vector port."""

    async def test_search_filtered_by_tenant(self) -> None:
        """given documents of two tenants and a search tool filtered by the caller's tenant, when
        the model searches, then it only sees that tenant's passages
        """
        vectors = MemoryVectors()
        await index(
            vectors,
            "acme-faq",
            "acme",
            ["Refunds take five days.", "Shipping is free above 50 EUR."],
        )
        await index(vectors, "globex-faq", "globex", ["Refunds are not possible."])
        self.assertEqual(await vectors.fingerprint("acme-faq"), "v1:2")

        async def search(input: JsonValue, ctx: ToolContext) -> JsonValue:
            query = str(input["query"]) if isinstance(input, dict) and "query" in input else ""
            response = await letters.embed(EmbeddingRequest(values=(query,)), ctx.signal)
            # The filter comes from the application's context, never from the model.
            assert isinstance(ctx.context, Caller)
            filter: Filter = [{"tenant": ctx.context.tenant}]
            hits = await vectors.query(response.embeddings[0], 2, filter)
            return [{"passage": hit.content, "document": hit.document_id} for hit in hits]

        tool = Tool[JsonValue](
            name="search",
            description="Search the help center.",
            input_schema={"type": "object", "properties": {"query": {"type": "string"}}},
            effect="read",
            execute=search,
        )
        model = ScriptedModel(
            [
                [
                    ToolCall(call_id="s1", name="search", input='{"query":"refunds"}'),
                    FinishPart(
                        finish_reason=FinishReason(unified="tool-calls"),
                        usage=ReportedUsage(input_tokens=10, output_tokens=5),
                    ),
                ],
                [
                    TextDeltaPart(delta="Refunds take five days."),
                    FinishPart(
                        finish_reason=FinishReason(unified="stop"),
                        usage=ReportedUsage(input_tokens=10, output_tokens=5),
                    ),
                ],
            ]
        )
        agent = define_agent(name="help", model=model, tools=[tool], budget=Budget(max_steps=2))

        await agent.run("How long do refunds take?", context=Caller(tenant="acme")).result

        sent = json.dumps(message_to_json(model.requests[1].messages[-1]))
        self.assertIn("Refunds take five days.", sent)
        self.assertNotIn("globex", sent)

        await vectors.delete_document("acme-faq")
        self.assertIsNone(await vectors.fingerprint("acme-faq"))


class MatchesFilterTest(OfflineTestCase):
    """matches_filter, the one filter rule."""

    def test_matches_filter(self) -> None:
        """given metadata and filters, when matchesFilter checks them, then every clause must
        hold, each key needs an own, strictly equal value, a missing key never matches, and an
        empty filter holds
        """
        tenant: FilterClause = {"tenant": "acme"}
        published: FilterClause = {"public": True}
        metadata: dict[str, JsonValue] = {"tenant": "acme", "public": True, "year": 2026}

        self.assertTrue(matches_filter(metadata, [tenant, published]))
        self.assertFalse(matches_filter(metadata, [tenant, {"public": False}]))
        self.assertFalse(matches_filter(metadata, [{"year": "2026"}]))
        # Strictly equal: a boolean is not a number, though Python's `True == 1`.
        self.assertFalse(matches_filter({"rank": 1}, [{"rank": True}]))
        self.assertFalse(matches_filter({"flag": False}, [{"flag": 0}]))
        self.assertTrue(matches_filter({"rank": 1}, [{"rank": 1.0}]))
        # A missing key is not None: failing closed keeps unlabelled documents out.
        self.assertFalse(matches_filter({"tenant": "acme"}, [{"archived": None}]))
        self.assertTrue(matches_filter({"archived": None}, [{"archived": None}]))
        # An empty filter or clause holds: refusing it is the caller's check.
        self.assertTrue(matches_filter(metadata, []))
        self.assertTrue(matches_filter(metadata, [{}]))

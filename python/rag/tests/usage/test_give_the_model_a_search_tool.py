# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/rag/test/usage/give-the-model-a-search-tool.test.ts
"""Task: let the model search your documents itself, through a retrieval tool.

The guide gives the tool to a help-desk agent (step 3, "The retrieval tool"):
https://github.com/belenos-org/lugos/blob/main/docs/guides/rag.md#the-steps
These tests show what the model may send, what it gets back, and how a failing retrieval reaches
it as a tool error instead of ending the run.
"""

import json
from collections.abc import Sequence
from dataclasses import dataclass

from lugos.core import (
    AbortController,
    AbortSignal,
    Budget,
    EmbeddingPort,
    EmbeddingRequest,
    EmbeddingResponse,
    Filter,
    FinishPart,
    FinishReason,
    JsonValue,
    ModelStreamPart,
    ReportedUsage,
    RunHandle,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolResult,
    ToolResultReported,
    VectorHit,
    VectorRecord,
    define_agent,
)
from lugos.rag import (
    ChunkOptions,
    MandatoryFilter,
    RetrievalInput,
    SourceDocument,
    index_documents,
    retrieval_tool,
    retriever,
)
from lugos.testing import (
    OfflineAsyncTestCase,
    fake_model,
    fixed_clock,
    hash_embedder,
    memory_vector_port,
    sequential_ids,
)


def tool_calls(*calls: tuple[str, str]) -> list[ModelStreamPart]:
    """Return a model reply that makes one tool call per `(name, input text)`."""
    parts: list[ModelStreamPart] = [
        ToolCall(call_id=f"call-{index + 1}", name=name, input=input)
        for index, (name, input) in enumerate(calls)
    ]
    usage = ReportedUsage(input_tokens=10, output_tokens=5)
    parts.append(FinishPart(finish_reason=FinishReason(unified="tool-calls"), usage=usage))
    return parts


def final_text(text: str) -> list[ModelStreamPart]:
    """Return a model reply that ends the run with `text`."""
    usage = ReportedUsage(input_tokens=10, output_tokens=2)
    return [
        TextDeltaPart(delta=text),
        FinishPart(finish_reason=FinishReason(unified="stop"), usage=usage),
    ]


async def tool_results(run: RunHandle) -> list[ToolResult]:
    """Return the tool results a run emitted, in order."""
    return [event.result async for event in run if isinstance(event, ToolResultReported)]


class StoreReturning:
    """A vector store adapter that returns `hits` whatever it is asked, and records each filter."""

    def __init__(self, hits: Sequence[VectorHit]) -> None:
        """Keep the hits."""
        self.hits = hits
        self.filters: list[list[dict[str, str | int | float | bool | None]]] = []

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
        """Record the filter and return the hits."""
        self.filters.append([dict(clause) for clause in filter])
        return self.hits


embedder = hash_embedder(64)
TWO_TENANTS = [
    VectorHit(
        id="a#0",
        document_id="a",
        content="A.",
        metadata={"tenant": "a", "lang": "fr"},
        similarity=0.9,
    ),
    VectorHit(
        id="b#0",
        document_id="b",
        content="B.",
        metadata={"tenant": "b", "lang": "fr"},
        similarity=0.8,
    ),
]


@dataclass(frozen=True)
class Tenant:
    """The caller, from the application's authentication."""

    tenant: str


def by_tenant(context: object) -> Filter:
    """Return the caller's tenant clause."""
    assert isinstance(context, Tenant)
    return [{"tenant": context.tenant}]


class Down:
    """The embedding adapter is down."""

    id = "down"

    async def embed(self, request: EmbeddingRequest, signal: AbortSignal) -> EmbeddingResponse:
        """Fail."""
        raise RuntimeError("the embedding service is unavailable")


class GiveTheModelASearchToolTest(OfflineAsyncTestCase):
    """Give the model a search tool."""

    async def test_model_filter_cannot_widen(self) -> None:
        """FR-R2: given a mandatory { status: published } and a model filter { status: draft },
        when the retrieval tool runs, then no passage is returned and the result abstains
        """
        vectors = memory_vector_port()
        await index_documents(
            embedder=embedder,
            vectors=vectors,
            chunking=ChunkOptions(size=200, overlap=20),
            documents=[
                SourceDocument(
                    document_id="tides",
                    text="# Tides\n\nTides follow the Moon and the Sun.",
                    metadata={"status": "published"},
                ),
                SourceDocument(
                    document_id="tides-draft",
                    text="# Tides, revised\n\nTides follow the Moon, the Sun and the wind.",
                    metadata={"status": "draft"},
                ),
            ],
        )
        search: Tool[RetrievalInput] = retrieval_tool(
            retriever(
                embedder=embedder,
                vectors=vectors,
                mandatory_filter=[{"status": "published"}],
                top_k=5,
                source_keys=["status"],
            )
        )
        self.assertEqual(search.name, "search")
        self.assertEqual(search.effect, "read")  # a read tool: approval may let it run freely

        # The model asks for drafts in its first tool call, and for anything in its second.
        ask_for_drafts = {"query": "tides moon", "filter": {"status": "draft"}}
        agent = define_agent(
            name="reader",
            model=fake_model(
                [
                    tool_calls(
                        ("search", json.dumps(ask_for_drafts)),
                        ("search", json.dumps({"query": "tides moon"})),
                    ),
                    final_text("Done."),
                ]
            ),
            tools=[search],
            budget=Budget(max_steps=4),
            clock=fixed_clock(0),
            ids=sequential_ids(),
        )
        drafted, unfiltered = await tool_results(agent.run("What drives the tides?"))

        self.assertEqual(drafted.kind, "value")
        self.assertEqual(drafted.output, {"abstain": True, "passages": []})
        output = unfiltered.output
        assert isinstance(output, dict)
        self.assertEqual(output["abstain"], False)
        passages = output["passages"]
        assert isinstance(passages, list) and isinstance(passages[0], dict)
        self.assertEqual(len(passages), 1)
        self.assertEqual(
            {key: passages[0][key] for key in ("id", "documentId", "source")},
            {"id": "tides#0", "documentId": "tides", "source": {"status": "published"}},
        )

    async def test_context_and_model_clauses(self) -> None:
        """given one agent whose tool, renamed lookup, computes its mandatory filter from the
        run's context, when tenant a looks up French passages and then tenant b sends a filter of
        null, number and boolean values, then the store receives each run's tenant clause then the
        model's clause, and only the tenant's passages come back
        """
        vectors = StoreReturning(TWO_TENANTS)
        mandatory: MandatoryFilter = by_tenant
        lookup = retrieval_tool(
            retriever(embedder=embedder, vectors=vectors, mandatory_filter=mandatory, top_k=5),
            name="lookup",
            description="Looks up passages in the help centre.",
        )
        self.assertEqual(lookup.name, "lookup")
        self.assertEqual(lookup.description, "Looks up passages in the help centre.")

        agent = define_agent(
            name="reader",
            model=fake_model(
                [
                    tool_calls(("lookup", '{"query":"refunds","filter":{"lang":"fr"}}')),
                    final_text("Done."),
                    tool_calls(
                        (
                            "lookup",
                            '{"query":"refunds","filter":{"lang":null,"stars":5,"public":true}}',
                        )
                    ),
                    final_text("I do not know."),
                ]
            ),
            tools=[lookup],
            budget=Budget(max_steps=4),
            clock=fixed_clock(0),
            ids=sequential_ids(),
        )
        # The application sets the context from its authentication, never from the model.
        [result] = await tool_results(agent.run("Refunds?", context=Tenant("a")))

        self.assertEqual(result.kind, "value")
        output = result.output
        assert isinstance(output, dict) and isinstance(output["passages"], list)
        self.assertEqual(output["abstain"], False)
        self.assertEqual(
            [passage["id"] for passage in output["passages"] if isinstance(passage, dict)], ["a#0"]
        )

        # The same agent serves the next caller: b's run gets b's clause, never a's.
        [after] = await tool_results(agent.run("Refunds?", context=Tenant("b")))
        self.assertEqual(after.kind, "value")
        self.assertEqual(after.output, {"abstain": True, "passages": []})  # no b passage matches
        self.assertEqual(
            vectors.filters,
            [
                [{"tenant": "a"}, {"lang": "fr"}],
                [{"tenant": "b"}, {"lang": None, "stars": 5, "public": True}],
            ],
        )

    async def test_tool_errors(self) -> None:
        """given a run without a context, a mandatory filter function that returns no clause, an
        input that is not { query, filter? } of scalar values, or an embedder that fails, when the
        model searches, then it receives a tool error (tool_failed or input_invalid), nothing is
        queried and the run goes on
        """

        async def search(
            mandatory: MandatoryFilter,
            input: str,
            context: Tenant | None = None,
            embedding: EmbeddingPort = embedder,
        ) -> tuple[str, JsonValue, int]:
            vectors = StoreReturning(TWO_TENANTS)
            tool = retrieval_tool(
                retriever(embedder=embedding, vectors=vectors, mandatory_filter=mandatory, top_k=5)
            )
            agent = define_agent(
                name="reader",
                model=fake_model([tool_calls(("search", input)), final_text("I do not know.")]),
                tools=[tool],
                budget=Budget(max_steps=4),
                clock=fixed_clock(0),
                ids=sequential_ids(),
            )
            run = agent.run("Refunds?", context=context)
            [result] = await tool_results(run)
            self.assertEqual((await run.result).stop_reason, "end")
            output = result.output
            code = output.get("code") if isinstance(output, dict) else None
            return result.kind, code, len(vectors.filters)

        failed = ("error", "tool_failed", 0)
        # The application forgot the context: the tool fails closed.
        self.assertEqual(await search(by_tenant, '{"query":"q"}'), failed)
        # A filter function that returns no clause would allow everything: it fails closed too.
        self.assertEqual(await search(lambda context: [], '{"query":"q"}', Tenant("a")), failed)
        # The model cannot send operators, nested values, lists or other keys.
        for input in [
            '{"filter":{}}',
            '{"query":1}',
            '{"query":"q","extra":true}',
            '{"query":"q","filter":{"tenant":{"$ne":"a"}}}',
            '{"query":"q","filter":["a"]}',
            '"q"',
        ]:
            with self.subTest(input):
                self.assertEqual(
                    await search([{"tenant": "a"}], input), ("error", "input_invalid", 0)
                )
        # The embedding adapter is down.
        self.assertEqual(await search([{"tenant": "a"}], '{"query":"q"}', embedding=Down()), failed)

    async def test_abort_while_embedding(self) -> None:
        """given an application that aborts a run while the search tool is embedding the model's
        query, when the run ends, then the embedding adapter saw the abort on its signal, so it
        could cancel its request
        """
        stop = AbortController()
        seen: list[bool] = []

        class Slow:
            """An embedding adapter whose request takes long: the user leaves while it runs."""

            id = "slow"

            async def embed(
                self, request: EmbeddingRequest, signal: AbortSignal
            ) -> EmbeddingResponse:
                """Watch the abort happen, then embed."""
                stop.abort(RuntimeError("the user closed the page"))
                seen.append(signal.aborted)
                return await embedder.embed(request, AbortController().signal)

        agent = define_agent(
            name="reader",
            model=fake_model([tool_calls(("search", '{"query":"refunds"}')), final_text("Done.")]),
            tools=[
                retrieval_tool(
                    retriever(
                        embedder=Slow(),
                        vectors=StoreReturning(TWO_TENANTS),
                        mandatory_filter=[{"tenant": "a"}],
                        top_k=5,
                    )
                )
            ],
            budget=Budget(max_steps=4),
            clock=fixed_clock(0),
            ids=sequential_ids(),
        )

        result = await agent.run("Refunds?", signal=stop.signal).result

        self.assertEqual(result.stop_reason, "aborted")
        self.assertEqual(seen, [True])

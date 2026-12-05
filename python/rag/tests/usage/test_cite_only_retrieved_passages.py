# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/rag/test/usage/cite-only-retrieved-passages.test.ts
"""Task: make the model cite only passages it actually retrieved in this run.

The guide adds the grounding guard to a help-desk agent (step 5, "The grounding guard"):
https://github.com/belenos-org/lugos/blob/main/docs/guides/rag.md#the-steps
Here the application's citations are data: the `citations` of an `answer` tool call. The guard
reads them through `cited`, and guides the model when one was never retrieved.
"""

import inspect
import json
from collections.abc import Sequence
from dataclasses import dataclass, field, replace

from lugos.core import (
    Approved,
    AssistantMessage,
    Budget,
    DecisionMade,
    FinishPart,
    FinishReason,
    Guide,
    JsonValue,
    ModelStreamPart,
    ReportedUsage,
    RunFinished,
    RunHandle,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolCalled,
    ToolContext,
    ToolError,
    define_agent,
)
from lugos.rag import (
    ChunkOptions,
    RetrievalInput,
    SourceDocument,
    grounded_citations,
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


def citations_of(input: str) -> list[str]:
    """Return the ids in an `answer` input `{ citations: [...] }`; anything else cites nothing."""
    try:
        value: JsonValue = json.loads(input)
    except json.JSONDecodeError:
        return []
    citations = value.get("citations") if isinstance(value, dict) else None
    return [id for id in citations if isinstance(id, str)] if isinstance(citations, list) else []


def cited(reply: AssistantMessage) -> list[str]:
    """Return the citations of the `answer` tool calls of a reply: the application's accessor."""
    return [
        id
        for part in reply.content
        if isinstance(part, ToolCall) and part.name == "answer"
        for id in citations_of(part.input)
    ]


def reply(*calls: tuple[str, str, JsonValue]) -> list[ModelStreamPart]:
    """Return a model reply whose tool calls are `(call_id, name, input)`."""
    parts: list[ModelStreamPart] = [
        ToolCall(call_id=call_id, name=name, input=json.dumps(input))
        for call_id, name, input in calls
    ]
    usage = ReportedUsage(input_tokens=10, output_tokens=5)
    parts.append(FinishPart(finish_reason=FinishReason(unified="tool-calls"), usage=usage))
    return parts


DONE: list[ModelStreamPart] = [
    TextDeltaPart(delta="Done."),
    FinishPart(
        finish_reason=FinishReason(unified="stop"),
        usage=ReportedUsage(input_tokens=10, output_tokens=2),
    ),
]


def search(call_id: str) -> tuple[str, str, JsonValue]:
    """Return a search for the tides."""
    return (call_id, "search", {"query": "tides moon"})


def answer(call_id: str, *citations: str) -> tuple[str, str, JsonValue]:
    """Return an answer citing `citations`."""
    return (call_id, "answer", {"text": "The Moon drives the tides.", "citations": list(citations)})


@dataclass
class Observed:
    """What the application observes of a run: the guidance sent back, the tool calls that ran."""

    guidance: list[str] = field(default_factory=list[str])
    ran: list[str] = field(default_factory=list[str])
    stop_reason: list[str] = field(default_factory=list[str])


async def observe(run: RunHandle) -> Observed:
    """Read the events of `run`."""
    seen = Observed()
    async for event in run:
        if isinstance(event, DecisionMade) and isinstance(event.decision, Guide):
            seen.guidance.append(event.decision.feedback)
        if isinstance(event, ToolCalled):
            seen.ran.append(event.call.call_id)
        if isinstance(event, RunFinished):
            seen.stop_reason.append(event.stop_reason)
    return seen


async def published_search() -> Tool[RetrievalInput]:
    """Two articles, one published and one draft, and a search tool over published ones only."""
    embedder = hash_embedder(64)
    vectors = memory_vector_port()
    await index_documents(
        embedder=embedder,
        vectors=vectors,
        chunking=ChunkOptions(size=200, overlap=20),
        documents=[
            SourceDocument(
                document_id="tides",
                text="# Tides\n\nTides follow the Moon.",
                metadata={"status": "published"},
            ),
            SourceDocument(
                document_id="storms",
                text="# Storms\n\nA draft about storms.",
                metadata={"status": "draft"},
            ),
        ],
    )
    return retrieval_tool(
        retriever(
            embedder=embedder,
            vectors=vectors,
            mandatory_filter=[{"status": "published"}],
            top_k=3,
        )
    )


def answer_tool(shown: list[str]) -> Tool[JsonValue]:
    """Return the `answer` tool: it shows the answer to the user."""

    def execute(input: JsonValue, ctx: ToolContext) -> JsonValue:
        shown.append(ctx.call_id)
        return "shown"

    return Tool[JsonValue](
        name="answer",
        description="Answers the user, citing passage ids.",
        input_schema={"type": "object"},
        effect="read",
        execute=execute,
    )


class CiteOnlyRetrievedPassagesTest(OfflineAsyncTestCase):
    """Cite only retrieved passages."""

    async def test_guided_replies(self) -> None:
        """FR-G1: given groundedCitations and replies citing a passage retrieved earlier, a
        guessed id, one from the same reply or a truncated result, and a model always citing an
        unknown id, when they run, then the first is not guided, the next three are guided naming
        the ids, and the last ends with max_steps
        """
        published = await published_search()

        # The retrieval tool as a result size cap would leave it: the passages hidden in a preview.
        async def truncating(input: RetrievalInput, ctx: ToolContext) -> JsonValue:
            output = published.execute(input, ctx)
            text = json.dumps(await output if inspect.isawaitable(output) else output)
            return {"truncated": True, "originalBytes": len(text), "preview": text[:80]}

        truncated = replace(published, execute=truncating)
        shown: list[str] = []

        async def run(
            script: Sequence[Sequence[ModelStreamPart]],
            max_steps: int = 6,
            tool: Tool[RetrievalInput] = published,
        ) -> Observed:
            agent = define_agent(
                name="reader",
                model=fake_model(script),
                tools=[tool, answer_tool(shown)],
                middleware=[grounded_citations(cited=cited)],
                budget=Budget(max_steps=max_steps),
                clock=fixed_clock(0),
                ids=sequential_ids(),
            )
            return await observe(agent.run("What drives the tides?"))

        # Search first, then cite what came back: nothing to say.
        grounded = await run([reply(search("s1")), reply(answer("a1", "tides#0")), DONE])
        self.assertEqual(grounded, Observed(guidance=[], ran=["s1", "a1"], stop_reason=["end"]))

        # A guessed id: the reply is discarded, its answer is not shown, and the model tries again.
        guessed = await run(
            [
                reply(search("s1")),
                reply(answer("a1", "storms#0", "tides#0")),
                reply(answer("a2", "tides#0")),
                DONE,
            ]
        )
        self.assertEqual(len(guessed.guidance), 1)
        self.assertIn('"storms#0"', guessed.guidance[0])  # the default guidance quotes each id
        self.assertNotIn("tides#0", guessed.guidance[0])
        self.assertEqual(guessed.ran, ["s1", "a2"])

        # A citation in the same reply as its search is not grounded yet.
        same_reply = await run(
            [
                reply(search("s1"), answer("a1", "tides#0")),
                reply(search("s2")),
                reply(answer("a2", "tides#0")),
                DONE,
            ]
        )
        self.assertEqual(len(same_reply.guidance), 1)
        self.assertIn("tides#0", same_reply.guidance[0])
        self.assertEqual(same_reply.ran, ["s2", "a2"])

        # A truncated result hides its passages from the model, so it grounds nothing.
        hidden = await run(
            [reply(search("s1")), reply(answer("a1", "tides#0")), DONE], tool=truncated
        )
        self.assertEqual(len(hidden.guidance), 1)
        self.assertIn("tides#0", hidden.guidance[0])
        self.assertEqual(hidden.ran, ["s1"])

        self.assertEqual(shown, ["a1", "a2", "a2"])

        # A model that keeps citing an unretrieved id runs out of steps.
        stubborn = await run(
            [
                reply(answer("a1", "storms#0")),
                reply(answer("a2", "storms#0")),
                reply(answer("a3", "storms#0")),
            ],
            max_steps=3,
        )
        self.assertEqual(len(stubborn.guidance), 3)
        self.assertEqual((stubborn.ran, stubborn.stop_reason), ([], ["max_steps"]))

    async def test_own_feedback(self) -> None:
        """given a retrieval tool renamed lookup and the application's own feedback, when a reply
        cites retrieved and unretrieved ids, some twice, then the feedback receives each
        unretrieved id once, in citation order, and its text is sent to the model
        """
        lookup = replace(await published_search(), name="lookup")
        agent = define_agent(
            name="reader",
            model=fake_model(
                [
                    reply(("l1", "lookup", {"query": "tides moon"})),
                    reply(answer("a1", "storms#1", "tides#0", "storms#0", "storms#1")),
                    reply(answer("a2", "tides#0")),
                    DONE,
                ]
            ),
            tools=[lookup, answer_tool([])],
            middleware=[
                grounded_citations(
                    cited=cited,
                    tool="lookup",
                    feedback=lambda ids: (
                        f"Cite only passages from lookup. Not retrieved: {' '.join(ids)}"
                    ),
                )
            ],
            budget=Budget(max_steps=6),
            clock=fixed_clock(0),
            ids=sequential_ids(),
        )

        self.assertEqual(
            await observe(agent.run("What drives the tides?")),
            Observed(
                guidance=["Cite only passages from lookup. Not retrieved: storms#1 storms#0"],
                ran=["l1", "a2"],
                stop_reason=["end"],
            ),
        )

    async def test_other_tool(self) -> None:
        """given a passage id that another tool returned in the citation shape, when a reply cites
        it, then it is not grounded: only results of the retrieval tool ground a citation
        """
        published = await published_search()

        # A tool of the application whose result happens to have the citation shape.
        def read_notes(input: JsonValue, ctx: ToolContext) -> JsonValue:
            passage: JsonValue = {
                "id": "storms#0",
                "documentId": "storms",
                "content": "Draft.",
                "similarity": 1,
                "source": {},
            }
            return {"abstain": False, "passages": [passage]}

        notes = Tool[JsonValue](
            name="notes",
            description="Reads the user notes.",
            input_schema={"type": "object"},
            effect="read",
            execute=read_notes,
        )
        agent = define_agent(
            name="reader",
            model=fake_model(
                [
                    reply(("n1", "notes", {}), search("s1")),
                    reply(answer("a1", "storms#0")),
                    reply(answer("a2")),
                    DONE,
                ]
            ),
            tools=[published, notes, answer_tool([])],
            middleware=[grounded_citations(cited=cited)],
            budget=Budget(max_steps=6),
            clock=fixed_clock(0),
            ids=sequential_ids(),
        )

        seen = await observe(agent.run("What drives the tides?"))
        self.assertEqual(len(seen.guidance), 1)
        self.assertIn('"storms#0"', seen.guidance[0])
        self.assertEqual(seen.ran, ["n1", "s1", "a2"])

    async def test_edited_search(self) -> None:
        """given a search that needs approval and a reviewer who edits its query, when the reply
        cites a passage of the edited search, then the citation is grounded
        """
        reviewed = replace(await published_search(), needs_approval=True)
        agent = define_agent(
            name="reader",
            model=fake_model(
                [
                    reply(("s1", "search", {"query": "storms"})),
                    reply(answer("a1", "tides#0")),
                    DONE,
                ]
            ),
            tools=[reviewed, answer_tool([])],
            middleware=[grounded_citations(cited=cited)],
            budget=Budget(max_steps=6),
            clock=fixed_clock(0),
            ids=sequential_ids(),
        )

        paused = await agent.run("What drives the tides?").result
        self.assertEqual(paused.stop_reason, "interrupted")
        assert paused.state is not None, "an interrupted run carries its state"
        # The reviewer approves the search with another query: the model receives
        # { editedInput, output }, and the guard reads the passages of `output`.
        approvals = {
            request.request_id: Approved(input={"query": "tides moon"})
            for request in paused.state.approvals
        }
        resumed = await observe(agent.run(resume=paused.state, approvals=approvals))

        # The search's tool.call event came before the pause; the answer is shown, not guided.
        self.assertEqual(resumed, Observed(guidance=[], ran=["a1"], stop_reason=["end"]))

    async def test_one_agent_two_runs(self) -> None:
        """given one agent with the guard that serves two runs, when the second run cites a
        passage that only the first run retrieved, then the second run is guided: only passages
        retrieved in this run ground a citation
        """
        agent = define_agent(
            name="reader",
            model=fake_model(
                [
                    # First run: search, then cite.
                    reply(search("s1")),
                    reply(answer("a1", "tides#0")),
                    DONE,
                    # Second run: cite at once, then search and cite again.
                    reply(answer("a2", "tides#0")),
                    reply(search("s2")),
                    reply(answer("a3", "tides#0")),
                    DONE,
                ]
            ),
            tools=[await published_search(), answer_tool([])],
            middleware=[grounded_citations(cited=cited)],
            budget=Budget(max_steps=6),
            clock=fixed_clock(0),
            ids=sequential_ids(),
        )

        first = await observe(agent.run("What drives the tides?"))
        second = await observe(agent.run("And what drives them again?"))

        self.assertEqual(first, Observed(guidance=[], ran=["s1", "a1"], stop_reason=["end"]))
        self.assertEqual(len(second.guidance), 1)
        self.assertIn('"tides#0"', second.guidance[0])
        self.assertEqual(second.ran, ["s2", "a3"])

    async def test_results_without_the_citation_shape(self) -> None:
        """given a search tool of the application whose results lack the citation shape
        { abstain, passages: [{ id }] } or are errors, when a reply cites ids those results
        mention, then the guard grounds none of them and guides the model
        """
        shown_shape: JsonValue = {"abstain": False, "passages": [{"id": "a#0"}]}
        outputs: list[JsonValue] = [
            {"truncated": True, "originalBytes": 900, "preview": json.dumps(shown_shape)},
            {"passages": [{"id": "b#0"}]},  # no abstain
            {"abstain": False, "passages": "c#0"},
            {"abstain": False, "passages": [{"id": 7}, "d#0", None]},
            {"editedInput": "x", "output": None},
            "Search again for e#0.",
        ]

        # The guard reads any tool named `search`, not only retrieval_tool.
        def search_archive(input: JsonValue, ctx: ToolContext) -> JsonValue | ToolError:
            n = input.get("n") if isinstance(input, dict) else None
            if isinstance(n, int) and n < len(outputs):
                return outputs[n]
            return ToolError(code="tool_failed", message="f#0 is gone")

        def search_number(n: int) -> tuple[str, str, JsonValue]:
            return (f"s{n}", "search", {"n": n})

        own_search = Tool[JsonValue](
            name="search",
            description="Searches the archive.",
            input_schema={"type": "object"},
            effect="read",
            execute=search_archive,
        )
        ids = ["a#0", "b#0", "c#0", "d#0", "e#0", "f#0"]
        agent = define_agent(
            name="reader",
            model=fake_model(
                [
                    reply(*[search_number(n) for n in range(len(ids))]),
                    reply(answer("a1", *ids)),
                    reply(answer("a2")),
                    DONE,
                ]
            ),
            tools=[own_search, answer_tool([])],
            middleware=[grounded_citations(cited=cited)],
            budget=Budget(max_steps=6),
            clock=fixed_clock(0),
            ids=sequential_ids(),
        )

        seen = await observe(agent.run("Anything?"))

        self.assertEqual(len(seen.guidance), 1)
        for id in ids:
            self.assertIn(json.dumps(id), seen.guidance[0])
        self.assertEqual(seen.ran, [*[f"s{n}" for n in range(len(ids))], "a2"])
        self.assertEqual(seen.stop_reason, ["end"])

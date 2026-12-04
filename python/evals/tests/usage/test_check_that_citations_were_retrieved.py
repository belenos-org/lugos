# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/evals/test/usage/check-that-citations-were-retrieved.test.ts
"""Check that citations were retrieved.

Task: check that the passages an answer cites were really retrieved during that run. This file
scores recorded runs to show which tool results count as retrieval and when a run cannot be
scored.
"""

import re
from collections.abc import Sequence

from lugos.core import (
    AgentEvent,
    JsonValue,
    RunFinished,
    RunResult,
    RunStarted,
    ToolResult,
    ToolResultKind,
    ToolResultReported,
    result_from_events,
)
from lugos.evals import (
    CitedAccessor,
    EvalCase,
    NotScored,
    Scored,
    ScorerInput,
    citations_in_context,
)
from lugos.testing import OfflineAsyncTestCase


# The application decides how an answer cites: here, `[passage id]` in its text.
def cited_in_text(result: RunResult) -> list[str]:
    """Return the ids an answer cites as `[id]`."""
    output = result.output
    return re.findall(r"\[([^\]]+)\]", output) if isinstance(output, str) else []


cited: CitedAccessor = cited_in_text


def passage(id: str) -> JsonValue:
    """Return a passage in the citation shape that retrieval tools return (lugos-rag's shape)."""
    return {
        "id": id,
        "documentId": id.split("#")[0],
        "content": f"Content of {id}.",
        "similarity": 0.8,
        "source": {"title": id},
    }


def tool_result(name: str, output: JsonValue, kind: ToolResultKind = "value") -> AgentEvent:
    """Return a recorded `tool.result` event: what the scorer reads to learn what was retrieved."""
    result = ToolResult(call_id=f"call-{name}", name=name, kind=kind, output=output)
    return ToolResultReported(result=result)


def search(*found: JsonValue) -> AgentEvent:
    """Return a search result holding `found`."""
    return tool_result("search", {"abstain": len(found) == 0, "passages": list(found)})


def recorded_run(events: Sequence[AgentEvent], answer: str) -> ScorerInput[EvalCase]:
    """Return the events of one run, as the application logged them, ending with the answer."""
    every: list[AgentEvent] = [
        RunStarted(run_id="run-1", agent="help-desk"),
        *events,
        RunFinished(stop_reason="end", output=answer),
    ]
    return ScorerInput(case=EvalCase(id="q1"), events=every, result=result_from_events(every))


class CheckThatCitationsWereRetrievedTest(OfflineAsyncTestCase):
    """Check that citations were retrieved."""

    async def test_share_of_cited_ids(self) -> None:
        """FR-SC2: given a run that cites retrieved and unretrieved passage ids read by a caller
        cited accessor, when citationsInContext scores it, then the score is the share of cited
        ids retrieved in that run and an answer without citations is not scored
        """
        scorer = citations_in_context(cited=cited, tool="search")
        retrieved = [search(passage("refunds#0"), passage("refunds#1"), passage("hours#0"))]

        # Four distinct ids cited, two of them retrieved; citing refunds#0 twice counts once.
        citing = recorded_run(
            retrieved, "Yes [refunds#0] [refunds#0], since [hours#0], see [cat#4] and [hr#1]."
        )
        # The most common run: it retrieved three passages and cites one of them. Retrieving more
        # than the answer cites does not lower the score.
        focused = recorded_run(retrieved, "Within 14 days [refunds#1].")
        silent = recorded_run(retrieved, "Yes.")

        self.assertEqual(scorer.name, "citationsInContext")
        self.assertEqual(await scorer.score(citing), Scored(score=0.5))
        self.assertEqual(await scorer.score(focused), Scored(score=1))
        self.assertEqual(
            await scorer.score(silent), NotScored(not_scored="the answer cites no passage")
        )

    async def test_named_tool(self) -> None:
        """given the retrieval tool named, when other tools, error results and plain-text results
        are in the run, then only the value results of that tool count as retrieved
        """
        scorer = citations_in_context(cited=cited, tool="search")
        hours: JsonValue = {"abstain": False, "passages": [passage("hours#0")]}
        run = recorded_run(
            [
                search(passage("refunds#0")),
                tool_result("crm", hours),
                # An error result counts for nothing, even when its output has the citation shape.
                tool_result("search", hours, "error"),
                tool_result("search", "plain text"),
            ],
            "See [refunds#0] and [hours#0].",
        )

        self.assertEqual(await scorer.score(run), Scored(score=0.5))

    async def test_any_tool(self) -> None:
        """given no tool named, when two tools return results in the citation shape and a third
        returns passages without abstain, then the first two count as retrieved and the third
        does not
        """
        scorer = citations_in_context(cited=cited)
        run = recorded_run(
            [
                search(passage("refunds#0")),
                tool_result("crm", {"abstain": False, "passages": [passage("hours#0")]}),
                # Not the citation shape `{ abstain, passages }`: not read as retrieval.
                tool_result("notes", {"passages": [passage("cat#4")]}),
            ],
            "See [refunds#0], [hours#0] and [cat#4].",
        )

        self.assertEqual(await scorer.score(run), Scored(score=2 / 3))

    async def test_truncated_or_malformed(self) -> None:
        """given a retrieval result that was truncated or holds a malformed passage, when
        citationsInContext scores the run, then the run is not scored, since a hidden passage
        must never pass
        """
        scorer = citations_in_context(cited=cited, tool="search")
        truncated = recorded_run(
            [
                search(passage("refunds#0")),
                tool_result(
                    "search",
                    {"truncated": True, "originalBytes": 90_000, "preview": '{"abstain":false'},
                ),
            ],
            "See [refunds#0].",
        )
        malformed = recorded_run(
            [tool_result("search", {"abstain": False, "passages": [{"id": "refunds#0"}]})],
            "See [refunds#0].",
        )
        # A truncated result of another tool hides no retrieval of the named one.
        other_truncated = recorded_run(
            [
                search(passage("refunds#0")),
                tool_result("crm", {"truncated": True, "originalBytes": 9, "preview": ""}),
            ],
            "See [refunds#0].",
        )

        self.assertEqual(
            await scorer.score(truncated),
            NotScored(not_scored="the result of tool search was truncated"),
        )
        self.assertEqual(
            await scorer.score(malformed), NotScored(not_scored="a retrieved passage is malformed")
        )
        self.assertEqual(await scorer.score(other_truncated), Scored(score=1))

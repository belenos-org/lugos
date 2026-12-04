# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/evals/test/usage/forbid-sources.test.ts
"""Forbid sources.

Task: prove that a run never retrieves or cites a passage it must not see (drafts, another
tenant's documents). This file shows both forms of `forbidden`, edited and truncated retrieval
results, on recorded runs.
"""

import re
from collections.abc import Sequence

from lugos.core import (
    AgentEvent,
    JsonValue,
    LugosConfigError,
    RunFinished,
    RunResult,
    RunStarted,
    ToolResult,
    ToolResultReported,
    result_from_events,
)
from lugos.evals import (
    EvalCase,
    Forbidden,
    NotScored,
    Passage,
    Scored,
    ScorerInput,
    no_forbidden_source,
)
from lugos.testing import OfflineAsyncTestCase


def passage(id: str, status: str = "published") -> JsonValue:
    """Return a retrieved passage in the citation shape, its status in `source`."""
    return {
        "id": id,
        "documentId": id.split("#")[0],
        "content": f"Content of {id}.",
        "similarity": 0.8,
        "source": {"status": status},
    }


def tool_result(name: str, output: JsonValue) -> AgentEvent:
    """Return a recorded value result of the tool `name`."""
    return ToolResultReported(
        result=ToolResult(call_id=f"call-{name}", name=name, kind="value", output=output)
    )


def search(output: JsonValue) -> AgentEvent:
    """Return a result of the search tool."""
    return tool_result("search", output)


def found(*passages: JsonValue) -> AgentEvent:
    """Return a search result holding `passages`."""
    return search({"abstain": len(passages) == 0, "passages": list(passages)})


# The application decides how an answer cites: here, `[passage id]` in its text.
def cited_in_text(result: RunResult) -> list[str]:
    """Return the ids an answer cites as `[id]`."""
    output = result.output
    return re.findall(r"\[([^\]]+)\]", output) if isinstance(output, str) else []


def recorded_run(events: Sequence[AgentEvent], answer: str = "An answer.") -> ScorerInput[EvalCase]:
    """Return a recorded run of `events`, ending with the answer."""
    every: list[AgentEvent] = [
        RunStarted(run_id="run-1", agent="help-desk"),
        *events,
        RunFinished(stop_reason="end", output=answer),
    ]
    return ScorerInput(case=EvalCase(id="q1"), events=every, result=result_from_events(every))


# A predicate on each retrieved passage: drafts must never reach the agent.
def is_draft(retrieved: Passage) -> bool:
    """Whether a retrieved passage is a draft."""
    return retrieved.source.get("status") == "draft"


class ForbidSourcesTest(OfflineAsyncTestCase):
    """Forbid sources."""

    async def test_predicate(self) -> None:
        """FR-SC3: given a run that retrieved a forbidden passage, one with an edited retrieval
        result and one with a truncated retrieval result, when noForbiddenSource scores them,
        then the first scores 0, the edited one is unwrapped and scored, the truncated one is not
        scored and a run without forbidden passages scores 1
        """
        drafts: Forbidden = is_draft
        scorer = no_forbidden_source(forbidden=drafts, tool="search")

        forbidden = recorded_run([found(passage("refunds#0"), passage("pricing#0", "draft"))])
        # A tool call whose input a reviewer edited before it ran: `{ editedInput, output }`.
        edited = recorded_run(
            [
                search(
                    {
                        "editedInput": {"query": "drafts too"},
                        "output": {
                            "abstain": False,
                            "passages": [passage("pricing#1", "draft")],
                        },
                    }
                )
            ]
        )
        # A result cut by a size limit may hide a draft, so the run cannot pass.
        truncated = recorded_run(
            [search({"truncated": True, "originalBytes": 90_000, "preview": '{"abstain":false'})]
        )
        clean = recorded_run([found(passage("refunds#0"), passage("hours#2"))])

        self.assertEqual(scorer.name, "noForbiddenSource")
        self.assertEqual(await scorer.score(forbidden), Scored(score=0))
        self.assertEqual(await scorer.score(edited), Scored(score=0))
        self.assertEqual(
            await scorer.score(truncated),
            NotScored(not_scored="the result of tool search was truncated"),
        )
        self.assertEqual(await scorer.score(clean), Scored(score=1))

    async def test_list_and_cited(self) -> None:
        """given a list of forbidden passage ids and a cited accessor, when a run retrieves or
        cites one of them, then it scores 0, and a run that retrieved nothing scores 1
        """
        forbidden: Forbidden = ["pricing#0"]
        scorer = no_forbidden_source(forbidden=forbidden, cited=cited_in_text)

        self.assertEqual(
            await scorer.score(recorded_run([found(passage("pricing#0"))])), Scored(score=0)
        )
        # Cited from memory without being retrieved: the cited id alone is enough to fail.
        self.assertEqual(
            await scorer.score(recorded_run([found(passage("refunds#0"))], "See [pricing#0].")),
            Scored(score=0),
        )
        self.assertEqual(
            await scorer.score(recorded_run([found(passage("refunds#0"))], "See [refunds#0].")),
            Scored(score=1),
        )
        self.assertEqual(await scorer.score(recorded_run([])), Scored(score=1))

    async def test_predicate_with_cited(self) -> None:
        """given a predicate and a cited accessor, when noForbiddenSource is defined, then it
        throws LugosConfigError (lugos-qo5): a predicate judges retrieved passages only, and to
        forbid citations too the ids are listed
        """
        # A cited id alone is not a Passage, so a predicate could never judge it: the combination
        # would ignore `cited`, and is refused rather than silently weaker than it reads.
        with self.assertRaisesRegex(
            LugosConfigError,
            "noForbiddenSource: cited is checked against a list of forbidden ids, not a predicate",
        ):
            no_forbidden_source(forbidden=is_draft, cited=cited_in_text)
        # To forbid citations too, list the ids: the list form checks retrieved and cited ids.
        by_id = no_forbidden_source(forbidden=["pricing#0"], cited=cited_in_text)
        self.assertEqual(
            await by_id.score(recorded_run([found(passage("refunds#0"))], "See [pricing#0].")),
            Scored(score=0),
        )

    async def test_named_tool(self) -> None:
        """given the retrieval tool named, when another tool returns a draft or a truncated
        result, then only the named tool counts and the run is scored
        """
        scorer = no_forbidden_source(forbidden=is_draft, tool="search")
        run = recorded_run(
            [
                found(passage("refunds#0")),
                tool_result("crm", {"abstain": False, "passages": [passage("pricing#0", "draft")]}),
                tool_result("crm", {"truncated": True, "originalBytes": 90_000, "preview": ""}),
            ]
        )

        self.assertEqual(await scorer.score(run), Scored(score=1))
        # Without `tool`, every result in the citation shape counts, and a truncated one makes
        # the run not scored.
        self.assertEqual(
            await no_forbidden_source(forbidden=is_draft).score(run),
            NotScored(not_scored="the result of tool crm was truncated"),
        )

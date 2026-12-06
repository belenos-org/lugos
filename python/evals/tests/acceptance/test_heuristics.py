# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/evals/test/acceptance/heuristics.test.ts
"""FR-EVL22: the heuristic scorers (ADR 0014, section 10), each against `case.expected.output`.

The test embedder of `tests/support/embedder.py` stands in for the reference's `hashEmbedder`.
"""

import json

from lugos.core import UNSET, Absent, JsonValue, RunFinished, RunResult, RunStarted, Usage
from lugos.evals import (
    EvalCase,
    Expected,
    Scored,
    Scorer,
    ScorerInput,
    embedding_similarity,
    exact_match,
    includes,
    json_match,
    regex_match,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.embedder import WordEmbedder


async def value(
    scorer: Scorer[EvalCase], expected: JsonValue | Absent, output: JsonValue
) -> float | str:
    """Return the score of `output` against `expected`, or the code of a run not scored."""
    case = EvalCase(id="q", expected=None if expected is UNSET else Expected(output=expected))
    events = [
        RunStarted(run_id="r", agent="a"),
        RunFinished(stop_reason="end", output=output),
    ]
    result = RunResult(
        stop_reason="end", output=output, usage=Usage(input_tokens=0, output_tokens=0)
    )
    scored = await scorer.score(ScorerInput(case=case, events=events, result=result))
    return scored.score if isinstance(scored, Scored) else (scored.code or "not_applicable")


class HeuristicsTest(OfflineAsyncTestCase):
    """FR-EVL22."""

    async def test_heuristics(self) -> None:
        """FR-EVL22: given exactMatch, includes, jsonMatch with ignored keys, regexMatch and
        embeddingSimilarity on hashEmbedder, when cases are scored, then the expected scores
        hold, and a case without expected.output or a zero vector is not scored
        """
        self.assertEqual(await value(exact_match(), "Within 14 days.", "Within 14 days."), 1)
        self.assertEqual(await value(exact_match(), "Within 14 days.", "within 14 days."), 0)
        self.assertEqual(await value(exact_match(), {"a": 1, "b": [2]}, {"b": [2], "a": 1}), 1)

        self.assertEqual(await value(includes(), "14 days", "Refunds take 14 days."), 1)
        self.assertEqual(await value(includes(), "14 days", "Refunds take two weeks."), 0)

        ignoring = json_match(ignore=["id", "at"])
        expected: JsonValue = {"order": {"id": "x", "total": 30, "lines": [{"sku": "A", "at": 1}]}}
        changed: JsonValue = {"order": {"id": "y", "total": 30, "lines": [{"sku": "A", "at": 2}]}}
        self.assertEqual(await value(ignoring, expected, changed), 1)
        as_text = json.dumps({"order": {"total": 30, "lines": [{"sku": "A"}]}})
        self.assertEqual(await value(ignoring, expected, as_text), 1)
        other: JsonValue = {"order": {"id": "x", "total": 31, "lines": [{"sku": "A"}]}}
        self.assertEqual(await value(ignoring, expected, other), 0)
        self.assertEqual(await value(json_match(), expected, "not json"), 0)

        pattern = "^Within \\d+ days\\.$"
        self.assertEqual(await value(regex_match(), pattern, "Within 14 days."), 1)
        self.assertEqual(await value(regex_match(), pattern, "In 14 days."), 0)

        similar = embedding_similarity(embedder=WordEmbedder(64))
        same = await value(similar, "refunds within fourteen days", "refunds within fourteen days")
        self.assertIsInstance(same, float)
        self.assertAlmostEqual(float(same), 1, places=9)
        related = await value(similar, "refunds within fourteen days", "refunds take fourteen days")
        self.assertIsInstance(related, float)
        self.assertGreater(float(related), 0)
        self.assertLess(float(related), 1)

        for scorer in (exact_match(), includes(), json_match(), regex_match(), similar):
            self.assertEqual(await value(scorer, UNSET, "anything"), "not_applicable")
        # A text without tokens embeds to a zero vector: no angle, so not scored.
        self.assertEqual(await value(similar, "refunds", "..."), "not_applicable")

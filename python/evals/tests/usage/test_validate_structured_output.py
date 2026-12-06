# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/evals/test/usage/validate-structured-output.test.ts
"""Task: check that every answer of a golden set has the structure the application expects.

`schema_valid` takes a validator, as an output schema holds one: hand-written here, or a wrapper
of the application's validation library.
"""

from collections.abc import Awaitable

from lugos.core import (
    AgentEvent,
    Invalid,
    Issue,
    JsonValue,
    LugosConfigError,
    RunFinished,
    RunStarted,
    Valid,
)
from lugos.evals import (
    CaseScores,
    EvalCase,
    Scored,
    ScoreResult,
    ScorerInput,
    ScorerSummary,
    define_scorer,
    run_golden_set,
    schema_valid,
)
from lugos.testing import OfflineAsyncTestCase


def answer(value: JsonValue) -> Valid[JsonValue] | Invalid:
    """Accept `{ answer: str, sources: [str] }`."""
    if isinstance(value, dict):
        text, sources = value.get("answer"), value.get("sources")
        if isinstance(text, str) and isinstance(sources, list):
            if all(isinstance(source, str) for source in sources):
                return Valid(value=value)
    return Invalid(issues=(Issue(message="an answer with its sources"),))


# The recorded runs of each case: one structured answer, one plain text.
OUTPUTS: dict[str, JsonValue] = {
    "structured": {"answer": "Within 14 days.", "sources": ["refunds#0"]},
    "plain-text": "Within 14 days.",
}


def recorded(case: EvalCase, trial: int) -> list[AgentEvent]:
    """Return the recorded run of `case`."""
    return [
        RunStarted(run_id=f"run-{case.id}", agent="help-desk"),
        RunFinished(stop_reason="end", output=OUTPUTS[case.id]),
    ]


class ValidateStructuredOutputTest(OfflineAsyncTestCase):
    """Validate structured output."""

    async def test_valid_and_invalid(self) -> None:
        """FR-SC4: given outputs valid and invalid against a schema, when schemaValid scores
        them, then a valid output scores 1 and an invalid one 0
        """
        report = await run_golden_set(
            cases=[EvalCase(id="structured"), EvalCase(id="plain-text")],
            run=recorded,
            scorers=[schema_valid(answer)],
        )

        self.assertEqual(
            report.results,
            (
                CaseScores(case_id="structured", scores={"schemaValid": Scored(score=1)}),
                CaseScores(case_id="plain-text", scores={"schemaValid": Scored(score=0)}),
            ),
        )

    async def test_asynchronous_validator(self) -> None:
        """given a hand-written asynchronous validator with the Standard Schema shape, when
        schemaValid scores runs with it, then it is used as is; a second schemaValid in the same
        set is refused unless renamed
        """

        # A validator may be asynchronous: the scorer awaits it.
        async def non_empty_text(value: JsonValue) -> Valid[str] | Invalid:
            if isinstance(value, str) and value != "":
                return Valid(value=value)
            return Invalid(issues=(Issue(message="a non-empty text"),))

        cases = [EvalCase(id="structured"), EvalCase(id="plain-text")]
        report = await run_golden_set(
            cases=cases, run=recorded, scorers=[schema_valid(non_empty_text)]
        )
        self.assertEqual(
            report.scorers["schemaValid"], ScorerSummary(mean=0.5, scored=2, not_scored=0)
        )

        # Each scorer is a column named after it: two schemaValid scorers in one set would merge.
        with self.assertRaises(LugosConfigError):
            await run_golden_set(
                cases=cases[:1],
                run=recorded,
                scorers=[schema_valid(answer), schema_valid(non_empty_text)],
            )

        # To check two schemas, give the second its own name with define_scorer.
        def text_valid(input: ScorerInput[EvalCase]) -> Awaitable[ScoreResult]:
            return schema_valid(non_empty_text).score(input)

        both = await run_golden_set(
            cases=cases[:1],
            run=recorded,
            scorers=[schema_valid(answer), define_scorer(name="textValid", score=text_valid)],
        )
        self.assertEqual(
            both.results[0].scores, {"schemaValid": Scored(score=1), "textValid": Scored(score=0)}
        )

# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/evals/test/acceptance/judges.test.ts
"""Judge scorers and agreement (ADR 0014, sections 5 and 7): FR-EVL7 to FR-EVL10.

Judges run on scripted models, with a fixed clock and sequential ids.
"""

import json
from collections.abc import Mapping, Sequence
from dataclasses import replace

from lugos.core import (
    UNSET,
    AgentEvent,
    Budget,
    ErrorPart,
    FinishPart,
    FinishReason,
    JsonFormat,
    JsonValue,
    LugosConfigError,
    Message,
    ModelRequest,
    ModelStreamPart,
    ReportedUsage,
    RunFinished,
    RunResult,
    RunStarted,
    SystemMessage,
    TextDeltaPart,
    ToolCall,
    Usage,
    UserMessage,
    message_to_json,
)
from lugos.evals import (
    Agreement,
    Expected,
    JudgeOptions,
    LabelPair,
    NotScored,
    PairwiseInput,
    PairwiseVerdicts,
    RunCase,
    Scored,
    Scorer,
    ScorerInput,
    agreement,
    judge_scorer,
    pairwise_judge,
    pairwise_scorer,
    run_golden_set,
)
from lugos.testing import FakeModel, OfflineAsyncTestCase, fake_model, fixed_clock, sequential_ids

USAGE = ReportedUsage(input_tokens=50, output_tokens=20)


def reply(text: str) -> list[ModelStreamPart]:
    """Return a turn answering `text`."""
    return [
        TextDeltaPart(delta=text),
        FinishPart(finish_reason=FinishReason(unified="stop"), usage=USAGE),
    ]


def as_json(value: JsonValue) -> list[ModelStreamPart]:
    """Return a turn answering `value` as JSON text."""
    return reply(json.dumps(value, separators=(",", ":")))


RUBRIC = "Grade whether the answer gives the refund delay stated in the expected answer."
QUESTION = "When are refunds paid?"
CASE = RunCase(
    id="refund-delay",
    input=QUESTION,
    expected=Expected(output="Within 14 days of the return."),
)
ACTUAL = "Refunds arrive within 14 days."


def events(output: JsonValue) -> list[AgentEvent]:
    """Return a recorded run answering `output`."""
    return [
        RunStarted(run_id="run-1", agent="help-desk"),
        RunFinished(stop_reason="end", output=output),
    ]


def judged(output: JsonValue = ACTUAL) -> ScorerInput[RunCase]:
    """Return the scorer input of CASE answered `output`."""
    result = RunResult(
        stop_reason="end", output=output, usage=Usage(input_tokens=0, output_tokens=0)
    )
    return ScorerInput(case=CASE, events=events(output), result=result)


def options(model: FakeModel, name: str = "judge", budget: Budget | None = None) -> JudgeOptions:
    """Return judge options on `model`, with a fixed clock and sequential ids."""
    return JudgeOptions(
        name=name,
        model=model,
        rubric=RUBRIC,
        budget=budget or Budget(max_steps=2),
        clock=fixed_clock(0),
        ids=sequential_ids("judge"),
    )


def text_of(messages: Sequence[Message]) -> str:
    """Return the JSON text of `messages`."""
    return json.dumps([message_to_json(message) for message in messages])


def first_request(model: FakeModel) -> ModelRequest:
    """Return the first request the model received."""
    if not model.requests:
        raise AssertionError("the judge sent no request")
    return model.requests[0]


class JudgeScorerTest(OfflineAsyncTestCase):
    """FR-EVL7."""

    async def test_reply_in_schema(self) -> None:
        """FR-EVL7: given judgeScorer on a model that replies in the schema, with a score then
        with a label, when a case is scored, then the score is the reply score or the label
        mapped score with explanation, label and usage, the rubric is the only system text, the
        judged material is only in the user message and toolChoice is none
        """
        scoring = fake_model([as_json({"reasoning": "Same delay.", "score": 0.75})])
        labelling = fake_model([as_json({"reasoning": "Same delay.", "label": "correct"})])

        by_score = judge_scorer(options(scoring), scale="score")
        by_label = judge_scorer(
            options(labelling), scale={"correct": 1, "partial": 0.5, "wrong": 0}
        )

        usage = Usage(input_tokens=50, output_tokens=20)
        self.assertEqual(
            await by_score.score(judged()),
            Scored(score=0.75, explanation="Same delay.", usage=usage),
        )
        self.assertEqual(
            await by_label.score(judged()),
            Scored(score=1, explanation="Same delay.", label="correct", usage=usage),
        )
        for model in (scoring, labelling):
            request = first_request(model)
            self.assertEqual(request.tool_choice, "none")
            self.assertEqual(request.tools, ())
            system = [m for m in request.messages if isinstance(m, SystemMessage)]
            self.assertEqual(system, [SystemMessage(content=RUBRIC)])
            others = text_of([m for m in request.messages if not isinstance(m, UserMessage)])
            users = text_of([m for m in request.messages if isinstance(m, UserMessage)])
            for material in (CASE.input, ACTUAL, "Within 14 days of the return."):
                self.assertNotIn(material, others)
                self.assertIn(json.dumps(json.dumps(material))[1:-1], users)


class JudgeFailuresTest(OfflineAsyncTestCase):
    """FR-EVL8."""

    async def test_failures_are_not_scored(self) -> None:
        """FR-EVL8: given a judge reply that is not JSON, one outside the schema, a judge run
        ending on its budget, a model error and a reply with a tool call, when a case is scored,
        then it is not scored with output_invalid for the first two and judge_failed for the
        others, never 0, and the report does not reject
        """
        tool_call: list[ModelStreamPart] = [
            ToolCall(call_id="c1", name="search", input="{}"),
            FinishPart(finish_reason=FinishReason(unified="tool-calls"), usage=USAGE),
        ]
        scripts: list[list[list[ModelStreamPart]]] = [
            [reply("It looks right.")],
            [as_json({"reasoning": "Fine.", "score": 2})],
            [as_json({"reasoning": "Fine.", "score": 0.5})],
            [[ErrorPart(error=RuntimeError("upstream down"), request_sent=True)]],
            [tool_call, tool_call],
        ]
        results: list[object] = []
        for index, script in enumerate(scripts):
            # The third judge has a budget too small for its single model call.
            budget = Budget(max_steps=2, max_input_tokens=1 if index == 2 else None)
            scorer = judge_scorer(options(fake_model(script), budget=budget), scale="score")
            report = await run_golden_set(
                cases=[CASE], run=lambda case, trial: events(ACTUAL), scorers=[scorer]
            )
            results.append(report.results[0].scores["judge"])

        self.assertEqual(
            [result.code if isinstance(result, NotScored) else result for result in results],
            ["output_invalid", "output_invalid", "judge_failed", "judge_failed", "judge_failed"],
        )


def verdict(value: str) -> list[ModelStreamPart]:
    """Return a turn giving a pairwise verdict."""
    return as_json({"reasoning": "Compared.", "verdict": value})


class PairwiseTest(OfflineAsyncTestCase):
    """FR-EVL9."""

    async def test_pairwise(self) -> None:
        """FR-EVL9: given pairwise replies that agree across both orders, that disagree, and
        where one order is invalid, when compare runs, then agreement gives the verdict,
        disagreement a tie and an invalid order not scored, raw holds both verdicts mapped back,
        and pairwiseScorer scores candidate 1, tie 0.5 and baseline 0
        """
        pair = PairwiseInput(input=QUESTION, baseline="In two weeks.", candidate=ACTUAL)

        # The second run shows the candidate first, so its "first" means the candidate.
        agreeing = fake_model([verdict("second"), verdict("first")])
        disagreeing = fake_model([verdict("first"), verdict("first")])
        invalid = fake_model([verdict("second"), reply("not json")])

        self.assertEqual(
            await pairwise_judge(options(agreeing, "pairwise"))(pair),
            PairwiseVerdicts(verdict="candidate", raw=("candidate", "candidate")),
        )
        self.assertEqual(
            await pairwise_judge(options(disagreeing, "pairwise"))(pair),
            PairwiseVerdicts(verdict="tie", raw=("baseline", "candidate")),
        )
        not_scored = await pairwise_judge(options(invalid, "pairwise"))(pair)
        self.assertEqual(getattr(not_scored, "code", None), "output_invalid")
        first, second = (
            text_of([m for m in request.messages if isinstance(m, UserMessage)])
            for request in agreeing.requests
        )
        self.assertLess(first.index("In two weeks."), first.index("14 days"))
        self.assertLess(second.index("14 days"), second.index("In two weeks."))

        async def score_of(script: list[list[ModelStreamPart]]) -> object:
            compare = pairwise_judge(options(fake_model(script), "pairwise"))
            scorer: Scorer[RunCase] = pairwise_scorer(compare, lambda case: "In two weeks.")
            result = await scorer.score(judged())
            return result.score if isinstance(result, Scored) else result

        self.assertEqual(await score_of([verdict("second"), verdict("first")]), 1)
        self.assertEqual(await score_of([verdict("tie"), verdict("tie")]), 0.5)
        self.assertEqual(await score_of([verdict("first"), verdict("second")]), 0)
        compare = pairwise_judge(options(fake_model([]), "pairwise"))
        unset: Scorer[RunCase] = pairwise_scorer(compare, lambda case: UNSET)
        absent = await unset.score(judged())
        self.assertEqual(getattr(absent, "code", None), "not_applicable")


class AgreementTest(OfflineAsyncTestCase):
    """FR-EVL10."""

    async def test_agreement(self) -> None:
        """FR-EVL10: given label pairs forming the 2x2 table of ADR 0014, then pairs with p_e =
        1, then a duplicate id, when agreement runs, then percent agreement and kappa equal 0.7
        and 0.4, kappa is null when p_e = 1, and a duplicate id throws
        """
        cells = [("yes", "yes", 20), ("yes", "no", 5), ("no", "yes", 10), ("no", "no", 15)]
        pairs = [
            LabelPair(id=f"{judge}-{human}-{index}", judge=judge, human=human)
            for judge, human, count in cells
            for index in range(count)
        ]

        result = agreement(pairs)

        self.assertAlmostEqual(result.agreement, 0.7, places=12)
        self.assertAlmostEqual(result.kappa or 0, 0.4, places=12)
        same = [LabelPair(id=id, judge="yes", human="yes") for id in ("a", "b")]
        self.assertEqual(agreement(same), Agreement(agreement=1, kappa=None))
        with self.assertRaises(LugosConfigError):
            agreement(
                [
                    LabelPair(id="a", judge="yes", human="yes"),
                    LabelPair(id="a", judge="no", human="yes"),
                ]
            )
        # A label scored outside [0, 1] is refused before any model call (judge finding 4).
        with self.assertRaises(LugosConfigError):
            judge_scorer(
                replace(options(fake_model([])), budget=Budget(max_steps=1)),
                scale={"good": 2, "bad": 0},
            )


def schema_accepts(schema: JsonValue, value: JsonValue) -> bool:
    """Return whether the subset of JSON Schema the judge sends accepts `value`."""
    if not isinstance(schema, dict):
        return False
    enum = schema.get("enum")
    if isinstance(enum, list) and value not in enum:
        return False
    kind, minimum, maximum = schema.get("type"), schema.get("minimum"), schema.get("maximum")
    if kind == "string":
        return isinstance(value, str)
    if kind == "number":
        if isinstance(value, bool) or not isinstance(value, int | float):
            return False
        low = minimum if isinstance(minimum, int | float) else value
        high = maximum if isinstance(maximum, int | float) else value
        return low <= value <= high
    properties, required = schema.get("properties"), schema.get("required")
    if kind != "object" or not isinstance(value, dict) or not isinstance(properties, dict):
        return False
    if not isinstance(required, list):
        return False
    return all(isinstance(key, str) and key in value for key in required) and all(
        schema_accepts(properties[key], field)
        if key in properties
        else schema.get("additionalProperties") is not False
        for key, field in value.items()
    )


class JudgeSchemaTest(OfflineAsyncTestCase):
    """The schema sent and the validator agree."""

    async def test_schema_and_validator_agree(self) -> None:
        """given fixture replies, when the JSON Schema sent to the model and the judge validator
        read them, then both accept exactly the same ones
        """
        fixtures: list[JsonValue] = [
            {"reasoning": "Fine.", "score": 0.5},
            {"reasoning": "Fine.", "score": 0},
            {"reasoning": "Fine.", "score": 1},
            {"reasoning": "Fine.", "score": 1.5},
            {"reasoning": "Fine.", "score": -0.1},
            {"reasoning": "Fine.", "score": "0.5"},
            {"reasoning": 3, "score": 0.5},
            {"score": 0.5},
            {"reasoning": "Fine."},
            {"reasoning": "Fine.", "score": 0.5, "extra": True},
            {"reasoning": "Fine.", "label": "correct"},
            [],
            "Fine.",
            None,
        ]
        for fixture in fixtures:
            with self.subTest(fixture=fixture):
                model = fake_model([as_json(fixture)])
                result = await judge_scorer(options(model), scale="score").score(judged())
                format = first_request(model).response_format
                if not isinstance(format, JsonFormat):
                    raise AssertionError("the judge asked for no JSON answer")
                accepts: Mapping[str, JsonValue] = format.schema
                self.assertEqual(isinstance(result, Scored), schema_accepts(dict(accepts), fixture))

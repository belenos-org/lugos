# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
# It ports packages/evals/test/acceptance/media-judge.test.ts once the pin moves (ADR 0026 §7).
"""Judges and passages with media (M20, ADR 0025 §5 and §7).

A judge's model sees each media part as a placeholder, never its payload or URL, and a content
result yields no passages.
"""

import json
from collections.abc import Sequence

from lugos.core import (
    AgentEvent,
    Budget,
    FilePart,
    ImagePart,
    JsonValue,
    ModelStreamPart,
    RunFinished,
    RunResult,
    RunStarted,
    TextPart,
    ToolResult,
    ToolResultReported,
    Usage,
    message_to_json,
    stream_part_from_json,
)
from lugos.evals import (
    Expected,
    JudgeOptions,
    RunCase,
    Scored,
    ScorerInput,
    citations_in_context,
    judge_scorer,
    no_forbidden_source,
    pairwise_judge,
    pairwise_scorer,
)
from lugos.testing import FakeModel, OfflineAsyncTestCase, fake_model, fixed_clock, sequential_ids

from ..support.media import PDF_DATA, PNG_DATA
from ..support.runs import as_list

NO_USAGE = Usage(input_tokens=0, output_tokens=0)


def scored_run(
    case: RunCase, output: JsonValue, events: Sequence[AgentEvent] = ()
) -> ScorerInput[RunCase]:
    """Return a run of `case` that ended with `output`, `events` between start and finish."""
    every: list[AgentEvent] = [
        RunStarted(run_id="run-1", agent="billing"),
        *events,
        RunFinished(stop_reason="end", output=output),
    ]
    result = RunResult(stop_reason="end", output=output, usage=NO_USAGE)
    return ScorerInput(case=case, events=every, result=result)


def turns(value: JsonValue) -> list[list[ModelStreamPart]]:
    """Return the scripted turns of a fixture."""
    return [[stream_part_from_json(part) for part in as_list(turn)] for turn in as_list(value)]


def reply(value: JsonValue) -> list[ModelStreamPart]:
    """Return a judge's reply: `value` as JSON text."""
    return turns([[{"type": "text-delta", "delta": json.dumps(value)}, STOP]])[0]


STOP: JsonValue = {"type": "finish", "finishReason": {"unified": "stop"}}


class JudgesAndPassagesWithMediaTest(OfflineAsyncTestCase):
    """Judges and passages over runs with media."""

    async def test_judges_and_passages_with_media(self) -> None:
        """FR-MED13: given a case whose input holds an image, a PDF and an image URL, judged by
        judgeScorer and pairwiseJudge, and a run whose retrieval tool returns citations as tool
        content, when they are scored, then each judge model sees [image image/png] and [file
        application/pdf report.pdf] and no base64 or URL, and the content result yields no
        passages
        """
        url = "https://files.example.test/scan.png?sig=SIGNED"
        case = RunCase(
            id="invoice",
            input=(
                TextPart(text="Is this invoice paid?"),
                ImagePart(media_type="image/png", data=PNG_DATA),
                FilePart(media_type="application/pdf", filename="report.pdf", data=PDF_DATA),
                ImagePart(media_type="image/jpeg", url=url),
            ),
            expected=Expected(output="Paid on 3 May."),
        )

        def fixed(name: str, rubric: str, model: FakeModel) -> JudgeOptions:
            return JudgeOptions(
                name=name,
                model=model,
                rubric=rubric,
                budget=Budget(max_steps=2),
                clock=fixed_clock(0),
                ids=sequential_ids("judge"),
            )

        def baseline_of(_case: RunCase) -> JsonValue:
            return "Paid."

        model = fake_model([reply({"reasoning": "Same date.", "score": 1})])
        judge = judge_scorer(fixed("judge", "Grade the payment date.", model), scale="score")
        judged = await judge.score(scored_run(case, "Paid on 3 May."))
        assert isinstance(judged, Scored)
        self.assertEqual((judged.score, judged.explanation), (1, "Same date."))
        pair_model = fake_model(
            [
                reply({"reasoning": "A.", "verdict": "tie"}),
                reply({"reasoning": "B.", "verdict": "tie"}),
            ]
        )
        pair = pairwise_judge(fixed("pair", "Prefer the exact date.", pair_model))
        compared = await pairwise_scorer(pair, baseline_of).score(
            scored_run(case, "Paid on 3 May.")
        )
        assert isinstance(compared, Scored)
        self.assertEqual(compared.label, "tie")

        for each in (model, pair_model):
            seen = json.dumps(
                [
                    [message_to_json(message) for message in request.messages[1:]]
                    for request in each.requests
                ]
            )
            self.assertIn("Is this invoice paid?", seen)
            self.assertIn("[image image/png]", seen)
            self.assertIn("[file application/pdf report.pdf]", seen)
            self.assertIn("[image image/jpeg]", seen)
            for text in (PNG_DATA, PDF_DATA, url, "files.example.test"):
                self.assertNotIn(text, seen)

        passage: JsonValue = {
            "id": "inv#0",
            "documentId": "inv",
            "content": "Paid on 3 May.",
            "similarity": 0.9,
            "source": {},
        }
        retrieved = ToolResultReported(
            result=ToolResult(
                call_id="c1",
                name="search",
                kind="content",
                output={"abstain": False, "passages": [passage]},
                content=(ImagePart(media_type="image/png", data=PNG_DATA),),
            )
        )
        scored = scored_run(case, "Paid on 3 May. [inv#0]", [retrieved])
        cited = await citations_in_context(cited=lambda _input: ["inv#0"]).score(scored)
        self.assertEqual(cited, Scored(score=0))
        barred = await no_forbidden_source(forbidden=["inv#0"]).score(scored)
        self.assertEqual(barred, Scored(score=1))

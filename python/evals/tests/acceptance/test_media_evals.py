# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Cases, judges and passages with media (M21, ADR 0026 §5; ADR 0025 §5 and §7).

The oracle is `conformance/fixtures/media/evals.json`: the cases the reference's `caseFromRun`
gives, the requests its judges' models receive, and the scores of its passage scorers. The
reference's two tests are ported beside it.
"""

import json
from collections.abc import Callable, Sequence
from typing import TypeVar

from lugos.core import (
    UNSET,
    AgentEvent,
    AssistantMessage,
    Budget,
    ContentPart,
    ConversationRef,
    FilePart,
    ImagePart,
    JsonValue,
    ModelStreamPart,
    RunFinished,
    RunInput,
    RunRecord,
    RunResult,
    RunStarted,
    SerializedRunState,
    StopEnd,
    SystemMessage,
    TextPart,
    ToolResult,
    ToolResultReported,
    Usage,
    UserMessage,
    event_from_json,
    message_to_json,
    part_to_json,
    run_record_from_json,
    stream_part_from_json,
)
from lugos.evals import (
    Expected,
    JudgeOptions,
    NotScored,
    RunCase,
    Scored,
    ScorerInput,
    case_from_run,
    citations_in_context,
    judge_scorer,
    no_forbidden_source,
    pairwise_judge,
    pairwise_scorer,
)
from lugos.testing import (
    FakeModel,
    OfflineAsyncTestCase,
    OfflineTestCase,
    fake_model,
    fixed_clock,
    sequential_ids,
)

from ..support.media import PNG_DATA, fixture, media_agent, run_input
from ..support.runs import as_int, as_list, as_object, as_str

T = TypeVar("T")
NO_USAGE = Usage(input_tokens=0, output_tokens=0)
PDF_DATA = "JVBERi0xLjQK"


def input_json(input: RunInput) -> JsonValue:
    """Return a run input as the reference writes it."""
    return input if isinstance(input, str) else [part_to_json(part) for part in input]


def case_json(case: RunCase) -> JsonValue:
    """Return a run case as the reference writes it."""
    expected = case.expected or Expected()
    trajectory: list[JsonValue] = [
        {"name": entry.name, "raw": entry.raw or ""}
        if entry.input is UNSET
        else {"name": entry.name, "input": entry.input}
        for entry in expected.trajectory or ()
    ]
    written: dict[str, JsonValue] = {"trajectory": trajectory}
    if expected.output is not UNSET:
        written = {"output": expected.output, **written}
    return {"id": case.id, "input": input_json(case.input), "expected": written}


def scored_json(result: Scored | NotScored) -> JsonValue:
    """Return a score as the reference writes it."""
    if not isinstance(result, Scored):
        return {"notScored": result.not_scored}
    written: dict[str, JsonValue] = {"score": result.score}
    if result.explanation is not None:
        written["explanation"] = result.explanation
    if result.label is not None:
        written["label"] = result.label
    if result.usage is not None:
        usage = result.usage
        written["usage"] = {"inputTokens": usage.input_tokens, "outputTokens": usage.output_tokens}
    return written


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


def constant(value: T) -> Callable[[object], T]:
    """Return a function that gives `value` whatever it is given."""
    return lambda _given: value


class MediaEvalsTest(OfflineAsyncTestCase):
    """Cases, judges and passages over runs with media."""

    async def test_media_evals(self) -> None:
        """FR-PMD11: given media/evals.json, records and runs with a text-only input and with an
        image and a PDF, judges over them, and a retrieval tool returning tool content, when
        case_from_run, the judges and the passage scorers read them, then the first gives the same
        string as before M21 and the others their parts, the judge's model sees [image image/png]
        and [file application/pdf report.pdf] and no base64 or URL, and the content result yields
        no passages
        """
        given = fixture("evals.json")
        forbidden = [as_str(each) for each in as_list(given["forbidden"])]
        for each in as_list(as_object(given["cases"])["runs"]):
            source = as_object(each)
            with self.subTest(case=source["name"]):
                if source["from"] == "events":
                    run = as_object(source["run"])
                    input = run_input(run["input"])
                    events = [event async for event in media_agent(run).run(input)]
                    case = case_from_run(id=as_str(source["name"]), input=input, events=events)
                else:
                    case = case_from_run(record=run_record_from_json(source["record"]))
                self.assertEqual(case_json(case), source["case"])

        for each in as_list(as_object(given["judges"])["cases"]):
            judged = as_object(each)
            with self.subTest(judge=judged["name"]):
                options = as_object(judged["judge"])
                clock, ids = as_object(options["clock"]), as_object(options["ids"])
                model = fake_model(turns(judged["replies"]))
                judge = JudgeOptions(
                    name=as_str(options["name"]),
                    model=model,
                    rubric=as_str(options["rubric"]),
                    budget=Budget(max_steps=as_int(as_object(options["budget"])["maxSteps"])),
                    clock=fixed_clock(as_int(clock["start"]), as_int(clock["step"])),
                    ids=sequential_ids(as_str(ids["prefix"])),
                )
                written = as_object(judged["case"])
                case = RunCase(
                    id=as_str(written["id"]),
                    input=run_input(written["input"]),
                    expected=Expected(output=as_object(written["expected"])["output"]),
                )
                if judged["scorer"] == "judge":
                    labels = as_object(options["scale"]).get("labels")
                    scorer = judge_scorer(
                        judge,
                        scale="score"
                        if labels is None
                        else {key: as_int(value) for key, value in as_object(labels).items()},
                    )
                else:
                    baseline = judged["baseline"]
                    scorer = pairwise_scorer(pairwise_judge(judge), constant(baseline))
                result = await scorer.score(scored_run(case, judged["output"]))
                self.assertEqual(scored_json(result), judged["result"])
                requests: JsonValue = [
                    [message_to_json(message) for message in request.messages]
                    for request in model.requests
                ]
                self.assertEqual(requests, judged["requests"])
                seen = json.dumps(requests)
                # The material is a JSON document inside the user text: the rendering twice escaped.
                rendered = json.dumps(json.dumps(as_str(judged["rendered"])))[1:-1]
                self.assertIn(rendered, seen)
                for text in forbidden:
                    self.assertNotIn(text, seen)

        for each in as_list(as_object(given["passages"])["cases"]):
            passages = as_object(each)
            with self.subTest(passages=passages["name"]):
                run = as_object(passages["run"])
                events = [event async for event in media_agent(run).run(run_input(run["input"]))]
                self.assertEqual(events, [event_from_json(e) for e in as_list(passages["events"])])
                cited = [as_str(id) for id in as_list(passages["cited"])]
                barred = [as_str(id) for id in as_list(passages["forbidden"])]
                last = events[-1]
                assert isinstance(last, RunFinished)
                result = RunResult(stop_reason="end", output=last.output, usage=NO_USAGE)
                case = RunCase(id="search", input="Is this invoice paid?", expected=Expected())
                scored = ScorerInput(case=case, events=events, result=result)
                results = as_object(passages["results"])
                in_context = await citations_in_context(cited=constant(cited)).score(scored)
                self.assertEqual(scored_json(in_context), results["citationsInContext"])
                no_forbidden = await no_forbidden_source(forbidden=barred).score(scored)
                self.assertEqual(scored_json(no_forbidden), results["noForbiddenSource"])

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


def record(
    content: Sequence[ContentPart], conversation: ConversationRef | None = None
) -> RunRecord:
    """Return a record of a run ended with `end`, whose user message holds `content`."""
    state = SerializedRunState(
        run_id="run-1",
        agent="billing",
        messages=(
            SystemMessage(content="Answer from the invoices."),
            UserMessage(content=tuple(content)),
            AssistantMessage(content=(TextPart(text="Paid on 3 May."),)),
        ),
        step=1,
        usage=Usage(input_tokens=10, output_tokens=5),
        pending_tool_calls=(),
        tool_results=(),
        approvals=(),
        conversation=conversation,
    )
    return RunRecord(
        run_id="run-1",
        status="ended",
        version=2,
        journal=(),
        end=StopEnd(stop_reason="end", output="Paid on 3 May."),
        state=state,
    )


class MediaCasesTest(OfflineTestCase):
    """Cases from runs with media."""

    def test_cases_from_runs_with_media(self) -> None:
        """FR-MED13: given records with a text-only input and with an input holding an image and a
        PDF, in a user message and as a conversation input, when caseFromRun reads them, then the
        first gives the same string as before M20 and the others their parts
        """
        parts: tuple[ContentPart, ...] = (
            TextPart(text="Is this invoice paid?"),
            ImagePart(media_type="image/png", data=PNG_DATA),
            FilePart(
                media_type="application/pdf",
                filename="report.pdf",
                url="https://files.example.test/report.pdf?sig=abc",
            ),
        )
        text = case_from_run(record=record([TextPart(text="Is it paid?")]))
        self.assertEqual(
            text,
            RunCase(
                id="run-1",
                input="Is it paid?",
                expected=Expected(output="Paid on 3 May.", trajectory=()),
            ),
        )
        self.assertEqual(case_from_run(record=record(parts)).input, parts)
        stored = record([TextPart(text="earlier")], ConversationRef(id="conv-1", input=parts))
        self.assertEqual(case_from_run(record=stored).input, parts)
        events: list[AgentEvent] = [
            RunStarted(run_id="run-2", agent="billing"),
            RunFinished(stop_reason="end", output="Paid."),
        ]
        self.assertEqual(case_from_run(id="case-1", input=parts, events=events).input, parts)

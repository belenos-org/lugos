# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/evals/test/acceptance/cases-from-runs.test.ts
"""Cases from runs (ADR 0014, section 3): FR-EVL1 to FR-EVL5.

Runs come from real agents on scripted models, or from records shaped as the core writes them.
"""

from collections.abc import AsyncIterator
from dataclasses import replace
from typing import Literal

from lugos.core import (
    AgentEvent,
    Budget,
    ErrorEnd,
    FinishPart,
    FinishReason,
    JsonValue,
    LugosConfigError,
    ModelStreamPart,
    ReportedUsage,
    RunFailed,
    RunFinished,
    RunInput,
    RunRecord,
    RunStarted,
    SerializableError,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    define_agent,
    run_record_from_json,
)
from lugos.evals import (
    EvalCase,
    Expected,
    RunCase,
    Scored,
    TrajectoryEntry,
    case_from_run,
    format_cases,
    read_cases,
    run_golden_set,
    trajectory_match,
)
from lugos.testing import (
    OfflineAsyncTestCase,
    OfflineTestCase,
    fake_model,
    fixed_clock,
    seeded_random,
    sequential_ids,
)


def finish(unified: Literal["stop", "tool-calls"]) -> ModelStreamPart:
    """Return the finish part of a model reply."""
    return FinishPart(
        finish_reason=FinishReason(unified=unified),
        usage=ReportedUsage(input_tokens=10, output_tokens=5),
    )


def ok(_input: JsonValue, _ctx: ToolContext) -> JsonValue:
    """Answer every tool call."""
    return {"ok": True}


def tool(name: str) -> Tool[JsonValue]:
    """Return a read tool named `name`."""
    return Tool(
        name=name,
        description=f"The {name} tool.",
        input_schema={"type": "object"},
        effect="read",
        execute=ok,
    )


async def scripted_run(
    calls: list[ModelStreamPart], answer: str, input: RunInput = "When are refunds paid?"
) -> list[AgentEvent]:
    """Return the events of a run whose model asks for `calls`, then answers `answer`."""
    agent = define_agent(
        name="help-desk",
        instructions="Answer from the knowledge base.",
        model=fake_model(
            [[*calls, finish("tool-calls")], [TextDeltaPart(delta=answer), finish("stop")]]
        ),
        tools=[tool("search"), tool("fetch"), tool("lookup")],
        budget=Budget(max_steps=3),
        clock=fixed_clock(0),
        ids=sequential_ids("run"),
    )
    return [event async for event in agent.run(input)]


SEARCH = ToolCall(call_id="c1", name="search", input='{"q":"refunds","limit":3}')
FETCH = ToolCall(call_id="c2", name="fetch", input="doc-7")


class ReplayTest(OfflineAsyncTestCase):
    """FR-EVL5."""

    async def test_replay(self) -> None:
        """FR-EVL5: given a case built from a recorded run, when it replays through runGoldenSet
        with a model scripted for the same tool calls, then trajectoryMatch same scores 1, and
        changing one tool name or one argument scores 0
        """
        recorded = case_from_run(
            id="refunds",
            input="When are refunds paid?",
            events=await scripted_run([SEARCH, FETCH], "Within 14 days."),
        )

        async def replay(calls: list[ModelStreamPart]) -> object:
            async def run(case: RunCase, trial: int) -> AsyncIterator[AgentEvent]:
                for event in await scripted_run(calls, "Within 14 days.", case.input):
                    yield event

            report = await run_golden_set(
                cases=[recorded], run=run, scorers=[trajectory_match("same")]
            )
            return report.results[0].scores["trajectoryMatch"]

        same = await replay([SEARCH, FETCH])
        renamed = await replay([SEARCH, ToolCall(call_id="c2", name="lookup", input="doc-7")])
        changed_search = ToolCall(call_id="c1", name="search", input='{"q":"refunds","limit":4}')
        changed = await replay([changed_search, FETCH])

        self.assertEqual(same, Scored(score=1))
        self.assertEqual(renamed, Scored(score=0))
        self.assertEqual(changed, Scored(score=0))


class CaseFromEventsTest(OfflineAsyncTestCase):
    """FR-EVL1."""

    async def test_case_from_events(self) -> None:
        """FR-EVL1: given a run ended with end, when caseFromRun reads its input, id and events,
        then the case holds the input, the expected output and the trajectory in call order, a
        non-JSON input stays raw, and an empty input throws
        """
        events = await scripted_run([SEARCH, FETCH], "Within 14 days.")

        recorded = case_from_run(id="refunds", input="When are refunds paid?", events=events)

        self.assertEqual(
            recorded,
            RunCase(
                id="refunds",
                input="When are refunds paid?",
                expected=Expected(
                    output="Within 14 days.",
                    trajectory=(
                        TrajectoryEntry(name="search", input={"q": "refunds", "limit": 3}),
                        TrajectoryEntry(name="fetch", raw="doc-7"),
                    ),
                ),
            ),
        )
        with self.assertRaises(LugosConfigError):
            case_from_run(id="refunds", input="", events=events)


SYSTEM: JsonValue = {"role": "system", "content": "Answer from the knowledge base."}


def user(text: str) -> JsonValue:
    """Return a user message of `text`."""
    return {"role": "user", "content": [{"type": "text", "text": text}]}


def assistant_text(text: str) -> JsonValue:
    """Return an assistant message of `text`."""
    return {"role": "assistant", "content": [{"type": "text", "text": text}]}


def conversation_record() -> RunRecord:
    """Return an ended record as the core writes it for a conversation run with two exchanges."""
    return run_record_from_json(
        {
            "runId": "run-3",
            "status": "ended",
            "version": 2,
            "journal": [],
            "end": {"stopReason": "end", "output": "Yes, by bank transfer."},
            "state": {
                "version": 1,
                "runId": "run-3",
                "agent": "help-desk",
                "step": 2,
                "usage": {"inputTokens": 40, "outputTokens": 12},
                "pendingToolCalls": [],
                "toolResults": [],
                "approvals": [],
                "conversation": {"id": "conv-1", "input": "Can it be a transfer?"},
                "messages": [
                    SYSTEM,
                    # The two stored exchanges, loaded before the run's own input.
                    user("When are refunds paid?"),
                    assistant_text("Within 14 days."),
                    user("How are they paid?"),
                    assistant_text("To the original card."),
                    user("Can it be a transfer?"),
                    {
                        "role": "assistant",
                        "content": [
                            {
                                "type": "tool-call",
                                "callId": "c1",
                                "name": "search",
                                "input": '{"q":"transfer"}',
                            }
                        ],
                    },
                    {
                        "role": "tool",
                        "content": [
                            {
                                "type": "tool-result",
                                "callId": "c1",
                                "name": "search",
                                "kind": "value",
                                "output": {"hits": 1},
                            }
                        ],
                    },
                    assistant_text("Yes, by bank transfer."),
                ],
            },
        }
    )


class CaseFromRecordTest(OfflineTestCase):
    """FR-EVL2 to FR-EVL4."""

    def test_case_from_record(self) -> None:
        """FR-EVL2: given an ended durable record of a conversation run with two stored
        exchanges, when caseFromRun reads it, then the input is the run own, the id defaults to
        the run id and the system message is never copied
        """
        recorded = case_from_run(record=conversation_record())

        self.assertEqual(
            recorded,
            RunCase(
                id="run-3",
                input="Can it be a transfer?",
                expected=Expected(
                    output="Yes, by bank transfer.",
                    trajectory=(TrajectoryEntry(name="search", input={"q": "transfer"}),),
                ),
            ),
        )
        self.assertNotIn("knowledge base", format_cases([recorded]))
        self.assertEqual(case_from_run(record=conversation_record(), id="transfer").id, "transfer")
        # A record with no user text has no input: refused, like the events form.
        record = conversation_record()
        state = replace(record.state, conversation=None, messages=record.state.messages[:1])
        with self.assertRaises(LugosConfigError):
            case_from_run(record=replace(record, state=state))

    def test_refused_runs(self) -> None:
        """FR-EVL3: given events ending in run.error, a record with end.error, a max_steps stop,
        no run.finished, or a record still running or interrupted, when caseFromRun reads them,
        then it throws LugosConfigError naming the stop reason or the error code
        """
        input = "When are refunds paid?"
        started = RunStarted(run_id="r", agent="help-desk")
        failed: list[AgentEvent] = [
            started,
            RunFailed(
                error=SerializableError(name="LugosError", code="model_failed", message="down")
            ),
        ]
        stopped: list[AgentEvent] = [started, RunFinished(stop_reason="max_steps")]
        ended = conversation_record()
        lost = SerializableError(name="LugosError", code="store_failed", message="lost")
        error_end = replace(ended, end=ErrorEnd(error=lost))

        with self.assertRaisesRegex(LugosConfigError, "model_failed"):
            case_from_run(id="a", input=input, events=failed)
        with self.assertRaisesRegex(LugosConfigError, "store_failed"):
            case_from_run(record=error_end)
        with self.assertRaisesRegex(LugosConfigError, "max_steps"):
            case_from_run(id="b", input=input, events=stopped)
        with self.assertRaises(LugosConfigError):
            case_from_run(id="c", input=input, events=[started])
        for status in ("running", "interrupted"):
            with self.subTest(status=status), self.assertRaises(LugosConfigError):
                case_from_run(record=replace(ended, status=status))

    def test_round_trip(self) -> None:
        """FR-EVL4: given generated cases, when formatCases writes them and readCases reads them
        back, then they are deep-equal, and a line whose expected has a bad shape throws naming
        its line
        """
        bad = [
            '{"id":"a","expected":"Within 14 days."}',
            '{"id":"b","expected":{"trajectory":{"name":"search"}}}',
            '{"id":"c","expected":{"trajectory":[{"name":"search"}]}}',
            '{"id":"d","expected":{"trajectory":[{"name":"search","raw":"x","input":1}]}}',
        ]
        for line in bad:
            with self.subTest(line=line):
                with self.assertRaisesRegex(
                    LugosConfigError, r"line 2: expected is not \{ output\?, trajectory\? \}"
                ):
                    read_cases(f"\n{line}")

        random = seeded_random(11)
        words = ["a", "é", '"quoted"', "line\nbreak", "", "x y"]

        def value(depth: int) -> JsonValue:
            kind = random.int(0, 5 if depth > 0 else 3)
            if kind in (0, 3):
                return random.pick(words)
            if kind == 1:
                return random.int(-5, 5) / 2
            if kind == 2:
                return random.pick([True, False, None])
            if kind == 4:
                return [value(depth - 1) for _ in range(random.int(0, 3))]
            return {f"k{index}": value(depth - 1) for index in range(random.int(0, 3))}

        def entry() -> TrajectoryEntry:
            if random.next() < 0.3:
                return TrajectoryEntry(name=random.pick(words), raw=random.pick(words))
            return TrajectoryEntry(name=random.pick(words), input=value(2))

        for _ in range(50):
            cases: list[EvalCase] = []
            for index in range(random.int(0, 4)):
                trajectory = tuple(entry() for _ in range(random.int(0, 3)))
                output = value(2)
                cases.append(
                    EvalCase(id=f"case-{index}", should_abstain=random.next() < 0.5)
                    if random.next() < 0.5
                    else EvalCase(
                        id=f"case-{index}", expected=Expected(output=output, trajectory=trajectory)
                    )
                )

            read = read_cases(format_cases(cases))

            self.assertEqual(
                [(case.id, case.should_abstain, case.expected) for case in read],
                [(case.id, case.should_abstain, case.expected) for case in cases],
            )

# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/evals/test/usage/turn-a-production-run-into-a-regression-case.test.ts
"""Turn a production run into a regression case.

Task: keep a good production run as a regression case, save the golden set as JSONL, and replay
it against a later version of the agent.
"""

import json

from lugos.core import (
    Agent,
    Budget,
    FinishPart,
    FinishReason,
    JsonValue,
    LugosConfigError,
    RunHandle,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    define_agent,
)
from lugos.evals import (
    Expected,
    JsonCase,
    RunCase,
    TrajectoryEntry,
    case_from_run,
    format_cases,
    read_cases,
    run_golden_set,
    trajectory_match,
)
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock, sequential_ids


def hits(_input: JsonValue, _ctx: ToolContext) -> JsonValue:
    """Search the help centre."""
    return {"hits": ["refunds-policy"]}


search: Tool[JsonValue] = Tool(
    name="search",
    description="Search the help centre.",
    input_schema={"type": "object", "properties": {"q": {"type": "string"}}},
    effect="read",
    execute=hits,
)


def help_desk(search_query: str, answer: str) -> Agent:
    """Return the agent in production: it searches once, then answers.

    The scripted model stands in for the real one, so the test runs offline.
    """
    return define_agent(
        name="help-desk",
        instructions="Answer from the help centre only.",
        model=fake_model(
            [
                [
                    ToolCall(call_id="c1", name="search", input=json.dumps(search_query)),
                    FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                ],
                [
                    TextDeltaPart(delta=answer),
                    FinishPart(finish_reason=FinishReason(unified="stop")),
                ],
            ]
        ),
        tools=[search],
        budget=Budget(max_steps=3),
        clock=fixed_clock(0),
        ids=sequential_ids("run"),
    )


class TurnAProductionRunIntoARegressionCaseTest(OfflineAsyncTestCase):
    """Turn a production run into a regression case."""

    async def test_replay(self) -> None:
        """given a run a reviewer marked as good, when caseFromRun records it and the golden set
        is saved and replayed, then the replay scores its tool calls against the recorded ones
        """
        input = "When are refunds paid?"
        events = [event async for event in help_desk("refunds", "Within 14 days.").run(input)]

        # The application keeps the input and the events it logged; the case id is its own.
        recorded = case_from_run(id="refund-delay", input=input, events=events)

        self.assertIsInstance(recorded, RunCase)
        self.assertIsInstance(recorded.expected, Expected)
        self.assertEqual(
            recorded,
            RunCase(
                id="refund-delay",
                input=input,
                expected=Expected(
                    output="Within 14 days.",
                    trajectory=(TrajectoryEntry(name="search", input="refunds"),),
                ),
            ),
        )

        # Saved next to the code as JSONL, so the golden set is versioned with the application.
        jsonl = format_cases([recorded])
        (saved,) = read_cases(jsonl)

        # A later version searches differently: the trajectory scorer catches it.
        async def replay(query: str) -> float | None:
            def run(case: JsonCase, trial: int) -> RunHandle:
                return help_desk(query, "Within 14 days.").run(input)

            report = await run_golden_set(
                cases=[saved], run=run, scorers=[trajectory_match("same")]
            )
            return report.scorers["trajectoryMatch"].mean

        self.assertEqual(await replay("refunds"), 1)
        self.assertEqual(await replay("refund delay"), 0)

    async def test_unsuccessful_run(self) -> None:
        """given a run that did not end with end, when caseFromRun records it, then it throws
        LugosConfigError naming the stop reason, since a case records a successful run
        """
        too_short = define_agent(
            name="help-desk",
            model=fake_model(
                [
                    [
                        ToolCall(call_id="c1", name="search", input='"refunds"'),
                        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                    ]
                ]
            ),
            tools=[search],
            budget=Budget(max_steps=1),
            clock=fixed_clock(0),
            ids=sequential_ids("run"),
        )
        events = [event async for event in too_short.run("When are refunds paid?")]

        with self.assertRaisesRegex(LugosConfigError, "stop reason max_steps"):
            case_from_run(id="cut-short", input="When are refunds paid?", events=events)

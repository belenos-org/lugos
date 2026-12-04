# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/evals/test/usage/turn-a-production-run-into-a-regression-case.test.ts
"""Turn a production run into a regression case.

Task: keep a good production run as a regression case, save the golden set as JSONL, and replay
it against a later version of the agent. The replay needs the golden-set runner (T20c2); this
file shows the case a run that did not succeed cannot give.
"""

from lugos.core import (
    Budget,
    FinishPart,
    FinishReason,
    JsonValue,
    LugosConfigError,
    Tool,
    ToolCall,
    ToolContext,
    define_agent,
)
from lugos.evals import case_from_run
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


class TurnAProductionRunIntoARegressionCaseTest(OfflineAsyncTestCase):
    """Turn a production run into a regression case."""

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

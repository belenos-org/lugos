# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/acceptance/usage-details.test.ts
"""Usage details: cache and reasoning counts."""

import json
from collections.abc import Sequence

from lugos.core import (
    AgentEvent,
    Approved,
    Budget,
    Decision,
    FinishPart,
    FinishReason,
    JsonValue,
    Middleware,
    ModelStreamPart,
    Proceed,
    ReportedUsage,
    StepContext,
    Tool,
    ToolCall,
    ToolContext,
    Usage,
    UsageReported,
    add_usage,
    define_agent,
    run_state_from_json,
    usage_to_json,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.scripted_model import FixedClock, ScriptedModel, SequentialIds, collect, text_turn


def seen_execute(_input: object, _ctx: ToolContext) -> JsonValue:
    """Return `seen`."""
    return "seen"


LOOK: Tool[object] = Tool(
    name="look",
    description="Looks.",
    input_schema={"type": "object"},
    effect="read",
    execute=seen_execute,
)
SEND: Tool[object] = Tool(
    name="send",
    description="Looks.",
    input_schema={"type": "object"},
    effect="external",
    needs_approval=True,
    execute=seen_execute,
)


def tool_turn(name: str, usage: ReportedUsage) -> list[ModelStreamPart]:
    """Return a reply that calls `name` and reports the given usage."""
    return [
        ToolCall(call_id="c1", name=name, input="{}"),
        FinishPart(finish_reason=FinishReason(unified="tool-calls"), usage=usage),
    ]


def usage_of(events: Sequence[AgentEvent]) -> list[Usage]:
    """Return the usages the events carry."""
    return [event.usage for event in events if isinstance(event, UsageReported)]


def detail_keys(usage: Usage) -> list[str]:
    """Return the keys of a usage's JSON form other than its totals."""
    return [key for key in usage_to_json(usage) if key not in ("inputTokens", "outputTokens")]


STATE_BEFORE_DETAILS = (
    '{"version":1,"runId":"id-1","agent":"mailer","messages":[{"role":"user","content":'
    '[{"type":"text","text":"Mail ops."}]},{"role":"assistant","content":[{"type":"tool-call",'
    '"callId":"c1","name":"send","input":"{}"}]}],"step":1,"usage":{"inputTokens":10,'
    '"outputTokens":5},"pendingToolCalls":[{"callId":"c1","name":"send","input":"{}"}],'
    '"toolResults":[],"approvals":[{"requestId":"id-3","reason":"send needs approval","call":'
    '{"callId":"c1","name":"send","input":"{}"},"effect":"external"}]}'
)
"""A run state serialized by the core at 5769429, before the detail fields existed.

A run interrupted for the approval of `send`, after one model call charged 10 input and 5 output
tokens.
"""


class UsageDetailsTest(OfflineAsyncTestCase):
    """Usage details."""

    async def test_details_summed(self) -> None:
        """FR-RES1: given two usages with detail counts, two without, and a run whose two model
        calls report cachedInputTokens 4 and none, when addUsage sums them and the run ends, then
        each detail is summed when either side has it, absent when neither has, and RunResult.usage
        and StepContext.usage hold cachedInputTokens 4 without being estimated
        """
        self.assertEqual(
            add_usage(
                Usage(input_tokens=10, output_tokens=5, cached_input_tokens=4),
                Usage(input_tokens=6, output_tokens=2, reasoning_tokens=1),
            ),
            Usage(input_tokens=16, output_tokens=7, cached_input_tokens=4, reasoning_tokens=1),
        )
        plain = add_usage(
            Usage(input_tokens=1, output_tokens=2), Usage(input_tokens=3, output_tokens=4)
        )
        self.assertEqual(plain, Usage(input_tokens=4, output_tokens=6))
        self.assertEqual(detail_keys(plain), [])

        seen: list[Usage] = []

        def watch(ctx: StepContext) -> Decision:
            seen.append(ctx.usage)
            return Proceed()

        model = ScriptedModel(
            [
                tool_turn(
                    "look", ReportedUsage(input_tokens=10, output_tokens=5, cached_input_tokens=4)
                ),
                text_turn(["Done."], 20, 3),
            ]
        )
        agent = define_agent(
            name="reader",
            model=model,
            tools=[LOOK],
            middleware=[Middleware(before_model=watch)],
            budget=Budget(max_steps=3),
            clock=FixedClock(),
            ids=SequentialIds(),
        )
        run = agent.run("Look.")
        events = await collect(run)
        result = await run.result

        self.assertEqual(
            usage_of(events),
            [
                Usage(input_tokens=10, output_tokens=5, cached_input_tokens=4),
                Usage(input_tokens=20, output_tokens=3),
            ],
        )
        self.assertEqual(
            seen,
            [
                Usage(input_tokens=0, output_tokens=0),
                Usage(input_tokens=10, output_tokens=5, cached_input_tokens=4),
            ],
        )
        self.assertEqual(
            result.usage, Usage(input_tokens=30, output_tokens=8, cached_input_tokens=4)
        )
        self.assertFalse(result.usage.estimated)

    async def test_invalid_details_dropped(self) -> None:
        """FR-RES2: given a finish part whose detail counts are -1, 1.5 and "3", then a run state
        serialized before the detail fields existed, when the model call is charged and the state
        resumes, then each invalid detail is absent, the totals are charged as before, and the
        resumed usage has no detail key
        """
        # A provider is not trusted: the counts come as parsed JSON, whatever their type.
        reported = ReportedUsage(
            input_tokens=10,
            output_tokens=5,
            cached_input_tokens=json.loads("-1"),
            cache_write_input_tokens=json.loads("1.5"),
            reasoning_tokens=json.loads('"3"'),
        )
        model = ScriptedModel([tool_turn("look", reported), text_turn(["Done."], 20, 3)])
        agent = define_agent(
            name="reader",
            model=model,
            tools=[LOOK],
            budget=Budget(max_steps=3),
            clock=FixedClock(),
            ids=SequentialIds(),
        )
        run = agent.run("Look.")
        usage = usage_of(await collect(run))
        self.assertEqual(
            usage,
            [Usage(input_tokens=10, output_tokens=5), Usage(input_tokens=20, output_tokens=3)],
        )
        self.assertEqual([key for each in usage for key in detail_keys(each)], [])
        self.assertEqual((await run.result).usage, Usage(input_tokens=30, output_tokens=8))

        state = run_state_from_json(json.loads(STATE_BEFORE_DETAILS))
        carried: list[Usage] = []

        def carry(ctx: StepContext) -> Decision:
            carried.append(ctx.usage)
            return Proceed()

        mailer = define_agent(
            name="mailer",
            model=ScriptedModel([text_turn(["Sent."], 20, 3)]),
            tools=[SEND],
            middleware=[Middleware(before_model=carry)],
            budget=Budget(max_steps=3),
            clock=FixedClock(),
            ids=SequentialIds(),
        )
        request_id = state.approvals[0].request_id
        resumed = mailer.run(resume=state, approvals={request_id: Approved()})
        await collect(resumed)
        result = await resumed.result
        self.assertEqual(result.stop_reason, "end")
        # The state's usage is carried into the resumed run; the result counts this execution's
        # calls.
        self.assertEqual(carried, [Usage(input_tokens=10, output_tokens=5)])
        self.assertEqual(result.usage, Usage(input_tokens=20, output_tokens=3))
        self.assertEqual(
            [key for each in [*carried, result.usage] for key in detail_keys(each)], []
        )
